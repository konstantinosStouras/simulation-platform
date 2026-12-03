/* Optional receiving SDK for new simulations. No backend writes or privileges.
   Load /simulation/integration.js, then await SimpIntegration.connect({simulation}).
   Existing integrations can continue using prefill.js without this SDK. */
(function () {
  'use strict';
  if (window.SimpIntegration) return;

  var scriptUrl = document.currentScript && document.currentScript.src;
  var readerUrl = new URL('prefill.js', scriptUrl || new URL('/simulation/integration.js', location.href));
  if (scriptUrl) readerUrl.search = new URL(scriptUrl, location.href).search;
  var loading = null, simulationOnPage = null;
  var norm = function (value) { return String(value == null ? '' : value).trim().toLowerCase(); };
  var sessionText = function (value) { return String(value == null ? '' : value).trim(); };
  var copy = function (value) { return JSON.parse(JSON.stringify(value)); };
  function own(object, key, value) {
    Object.defineProperty(object, key, {value: value, enumerable: true, writable: true, configurable: true});
  }
  function frozen(value) {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
      Object.keys(value).forEach(function (key) { frozen(value[key]); });
      Object.freeze(value);
    }
    return value;
  }
  function identity(profile) {
    var email = norm(profile && profile.email), id = norm(profile && profile.studentId);
    if (!email || !id) throw new Error('The platform registration needs both email and student ID.');
    return JSON.stringify([email, id]);
  }
  function sameLaunch(a, b) {
    return !!(a && b && a.sim === b.sim && a.launchId === b.launchId && a.uid === b.uid &&
      Number(a.ts) === Number(b.ts) && sessionText(a.session) === sessionText(b.session) &&
      JSON.stringify(a.profile) === JSON.stringify(b.profile));
  }
  function loadReader(simulation) {
    if (typeof window.simpReadHandoff === 'function') return Promise.resolve();
    if (loading) return loading;
    window.SIMP_EXPECT = simulation;
    loading = new Promise(function (resolve, reject) {
      var script = document.createElement('script');
      var finished = false;
      var timer = setTimeout(function () { finish(new Error('The platform registration reader did not load.')); }, 15000);
      function finish(error) {
        if (finished) return;
        finished = true; clearTimeout(timer);
        script.onload = script.onerror = null;
        if (error) { if (script.remove) script.remove(); reject(error); }
        else resolve();
      }
      script.src = readerUrl.href;
      script.async = true;
      script.onload = function () {
        finish(typeof window.simpReadHandoff === 'function' ? null : new Error('The platform registration reader is unavailable.'));
      };
      script.onerror = function () { finish(new Error('The platform registration reader could not be loaded.')); };
      (document.head || document.documentElement).appendChild(script);
    }).catch(function (error) { loading = null; throw error; });
    return loading;
  }

  async function connect(options) {
    options = options || {};
    var simulation = options.simulation;
    if (typeof simulation !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,79}$/.test(simulation)) {
      throw new Error('Provide the simulation key from the platform catalog.');
    }
    if ((simulationOnPage && simulationOnPage !== simulation) ||
        (window.SIMP_EXPECT && window.SIMP_EXPECT !== simulation)) {
      throw new Error('This page is already bound to another simulation.');
    }
    simulationOnPage = simulation;
    window.SIMP_EXPECT = simulation;
    await loadReader(simulation);
    var received = window.simpReadHandoff(simulation);
    if (!received) {
      if (new URLSearchParams(location.search || '').has('simpLaunch')) {
        throw new Error('This platform launch is invalid, expired, or belongs to another registration. Reopen it from the platform.');
      }
      return null;
    }
    if (received.sim !== simulation) throw new Error('The platform launch belongs to another simulation.');
    if (!received.profile || typeof received.profile !== 'object' || Array.isArray(received.profile)) {
      throw new Error('The platform registration is invalid.');
    }
    if (Object.prototype.hasOwnProperty.call(options, 'session') && sessionText(options.session) !== sessionText(received.session)) {
      throw new Error('The platform launch belongs to another session.');
    }
    var handoff = frozen(copy(received));
    var profile = handoff.profile, pair = identity(profile);
    var completion = window.simpMarkCompleted;
    var completionBound = sameLaunch(handoff, window.SIMP_HANDOFF);

    function assertCurrent() {
      if (!sameLaunch(handoff, window.simpReadHandoff(simulation))) {
        throw new Error('The active platform registration or launch changed. Reopen this simulation from the platform.');
      }
      return true;
    }
    function registration() {
      assertCurrent();
      var result = {};
      Object.keys(profile).forEach(function (key) { own(result, key, copy(profile[key])); });
      // Flat fields remain compatible with existing participant exports. The
      // complete original map also survives collisions with metadata names.
      own(result, 'profile', copy(profile));
      own(result, 'source', 'simulation-platform');
      own(result, 'sim', simulation);
      own(result, 'session', handoff.session || null);
      own(result, 'launchId', handoff.launchId || null);
      own(result, 'uid', handoff.uid || null);
      return result;
    }
    async function identityKey() {
      if (!crypto.subtle) throw new Error('Secure browser storage is required for participant identity.');
      var digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pair));
      return Array.prototype.map.call(new Uint8Array(digest), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
    }
    function assertCompatible(existingPlatform) {
      if (existingPlatform == null) return true;
      if (typeof existingPlatform !== 'object' || Array.isArray(existingPlatform)) {
        throw new Error('The existing participant registration is invalid.');
      }
      if (!Object.keys(existingPlatform).length) return true;
      var candidates = [existingPlatform], completeIdentity = false;
      if (existingPlatform.profile && typeof existingPlatform.profile === 'object' && !Array.isArray(existingPlatform.profile)) candidates.push(existingPlatform.profile);
      candidates.forEach(function (candidate) {
        var email = norm(candidate.email), id = norm(candidate.studentId);
        // A complete nested profile cannot excuse conflicting partial flat
        // identity, or vice versa. Every supplied identifier must agree.
        if ((email && email !== norm(profile.email)) || (id && id !== norm(profile.studentId))) {
          throw new Error('This participant already belongs to another registration.');
        }
        if (email && id) completeIdentity = true;
      });
      if (!completeIdentity) throw new Error('The platform registration needs both email and student ID.');
      return true;
    }
    function complete() {
      assertCurrent();
      if (!completionBound || typeof completion !== 'function' || !sameLaunch(handoff, window.SIMP_HANDOFF)) {
        throw new Error('The completion callback does not belong to this platform launch.');
      }
      if (completion() !== true) throw new Error('The platform did not accept this completion.');
      return true;
    }
    return Object.freeze({simulation: simulation, session: handoff.session || null,
      launchId: handoff.launchId || null, platformUid: handoff.uid || null,
      profile: profile, registration: registration, identityKey: identityKey,
      assertCurrent: assertCurrent, assertCompatible: assertCompatible, complete: complete});
  }

  function flattenProfile(profile, options) {
    if (!profile || typeof profile !== 'object' || Array.isArray(profile)) throw new Error('Provide a profile object to export.');
    options = options || {};
    var prefix = options.prefix == null ? 'platform_' : String(options.prefix), result = {};
    Object.keys(profile).sort().forEach(function (key) {
      var value = profile[key];
      if (value != null && typeof value === 'object') value = JSON.stringify(value);
      else if (value == null) value = '';
      // This is a spreadsheet-cell safeguard, not CSV quoting. The export
      // writer must still quote delimiters, newlines, and quotes correctly.
      if (options.safeCells !== false && typeof value === 'string' && /^[\s]*[=+@-]/.test(value)) value = "'" + value;
      own(result, prefix + key, value);
    });
    return result;
  }
  window.SimpIntegration = Object.freeze({version: 1, connect: connect, flattenProfile: flattenProfile});
}());
