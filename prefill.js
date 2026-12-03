/* Simulation Platform — OPTIONAL drop-in prefill for hosted simulations.
   Include on a simulation's page (any position; it waits for the DOM):
       <script src="/simulation/prefill.js" defer></script>
   It reads the launch handoff the platform wrote to localStorage
   ('simp:handoff:v1' — same origin, so every app under stouras.com can see
   it) and fills the simulation's own registration/join form with the
   student's saved details. Design rules:
     - Does NOTHING when there is no fresh handoff — the app keeps working
       standalone exactly as before (the drop-in is inert outside the
       platform flow).
     - Fields are found by (1) an explicit data-simp="<key>" attribute, or
       (2) label text (the built-in map below) — this is what reaches the
       dynamically-built, id-less forms (portfoliofit's buildField,
       ideasearchlab's React inputs).
     - React-controlled inputs are set through the native value setter and a
       bubbling 'input' event, so component state updates too.
     - A field is only filled while empty and only once; nothing is ever
       auto-submitted. Radio groups are matched by their name attribute.
   A page can set window.SIMP_EXPECT = '<catalog key>' before this script to
   accept only handoffs meant for it. */
(function () {
  'use strict';
  var KEY = 'simp:handoff:v1';
  var MAX_AGE_MS = 6 * 60 * 60 * 1000;      // ignore handoffs older than 6 h
  var OBSERVE_MS = 45 * 60 * 1000;          // watch late-built forms this long

  function ownsHandoff(value) {
    var current = JSON.parse(localStorage.getItem('simp:profile:v1') || 'null');
    var uid = localStorage.getItem('simp:profile-uid:v1');
    var norm = function (s) { return String(s || '').trim().toLowerCase(); };
    return !!(current && ((value.uid && uid === value.uid) ||
      (norm(current.email) && norm(current.studentId) &&
       norm(current.email) === norm(value.profile.email) && norm(current.studentId) === norm(value.profile.studentId))));
  }

  // Export even on standalone pages: custom app readers use this same
  // transport rather than racing the one global legacy handoff slot.
  window.simpReadHandoff = function (expected) {
    expected = expected || window.SIMP_EXPECT || '';
    function valid(value) {
      var age = value && Date.now() - Number(value.ts);
      return !!(value && value.profile && typeof value.profile === 'object' &&
        value.sim && (!expected || value.sim === expected) &&
        Number.isFinite(age) && age >= -60000 && age <= MAX_AGE_MS &&
        (value.v < 2 || !value.launchId || ownsHandoff(value)));
    }
    try {
      var params = new URLSearchParams(location.search || '');
      var explicit = params.has('simpLaunch'), token = params.get('simpLaunch');
      var tabKey = 'simp:tab-handoff:v1:' + expected;
      var value = null;
      if (explicit) {
        // An unknown/expired token is never permission to consume a different
        // launch or a different student's profile from the compatibility slot.
        if (!token || !/^[a-zA-Z0-9_-]{16,80}$/.test(token)) return null;
        value = JSON.parse(localStorage.getItem('simp:launch:v1:' + token) || 'null');
        if (!valid(value) || value.launchId !== token) return null;
      } else {
        try { value = JSON.parse(sessionStorage.getItem(tabKey) || 'null'); } catch (ignore) {}
        var session = params.get('code') || params.get('session') || params.get('s');
        if (value && session && String(session).trim().toLowerCase() !== String(value.session || '').trim().toLowerCase()) return null;
        if (!valid(value)) {
          value = JSON.parse(localStorage.getItem(KEY) || 'null');
          // A v2 launch must be explicitly addressed or already bound to this
          // tab. Only old deployments' v1 snapshots may use the legacy path.
          if (!valid(value) || value.v >= 2 || value.launchId) return null;
        }
      }
      try { sessionStorage.setItem(tabKey, JSON.stringify(value)); } catch (ignore) {}
      return value;
    } catch (e) { return null; }
  };

  var h = window.simpReadHandoff(window.SIMP_EXPECT);
  if (!h) return;

  var V = {};
  Object.keys(h.profile).forEach(function (k) { V[k] = h.profile[k]; });
  if (h.session) V.session = h.session;
  window.SIMP_HANDOFF = h;                  // apps may also read it directly

  /* Completion marker: a simulation calls window.simpMarkCompleted() from its
     own thank-you / done screen. Defined ONLY on a genuine platform launch
     (fresh matching handoff), so standalone visitors and admin previews can
     never stamp it. The platform's student page reads 'simp:completed:v1' to
     badge the card "✓ Completed" and block a second play of the same run. */
  window.simpMarkCompleted = function () {
    try {
      // An old game tab may finish after another student logs into this shared
      // computer. Never attribute that completion to the new registration.
      // The stable uid also permits an instructor's correction of name/ID/email.
      if (!ownsHandoff(h)) return false;
      var m = JSON.parse(localStorage.getItem('simp:completed:v1') || '{}');
      var previous = m[h.sim];
      if (previous && Number(previous.launchedAt) > Number(h.ts)) return false;
      m[h.sim] = { ts: Date.now(), session: h.session || null,
        launchId: h.launchId || null, launchedAt: Number(h.ts) || 0 };
      localStorage.setItem('simp:completed:v1', JSON.stringify(m));
      return true;
    } catch (e) { return false; }
  };

  var LABELS = [
    ['studentId',      /university\s+student\s*id|participant\s*id|student\s*id|prolific\s*id/i],
    ['email',          /e-?mail/i],
    ['name',           /full\s*name|^your\s+name/i],
    ['age',            /^age\b/i],
    ['gender',         /^gender/i],
    ['nationality',    /nationality/i],
    ['country',        /country\s+of\s+residence|^country\b/i],
    ['levelOfStudy',   /level\s+of\s+study/i],
    ['workExperience', /work\s+experience/i],
    ['occupation',     /occupation/i],
    ['industry',       /industr/i],
    ['englishFluency', /english/i],
    ['session',        /session\s*(code|id)|game\s*code|join\s*code|entry\s*code/i]
  ];
  var SKIP_TYPES = { hidden: 1, submit: 1, button: 1, password: 1, file: 1, checkbox: 1, image: 1, reset: 1, range: 1, color: 1 };
  var done = (typeof WeakSet !== 'undefined') ? new WeakSet() : { add: function () {}, has: function () { return false; } };

  function setNative(el, val) {
    var proto = el.tagName === 'SELECT' ? window.HTMLSelectElement.prototype
              : el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype
              : window.HTMLInputElement.prototype;
    var desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set) desc.set.call(el, val); else el.value = val;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
  function labelText(el) {
    var t = '';
    var lab = el.closest && el.closest('label');
    if (lab) t += ' ' + lab.textContent;
    if (el.id) {
      var forLab = document.querySelector('label[for="' + (window.CSS && CSS.escape ? CSS.escape(el.id) : el.id) + '"]');
      if (forLab) t += ' ' + forLab.textContent;
    }
    var prev = el.previousElementSibling;
    if (prev && (prev.tagName === 'LABEL' || /label/i.test(prev.className))) t += ' ' + prev.textContent;
    if (!t.trim() && el.parentElement &&
        el.parentElement.querySelectorAll('input, select, textarea').length === 1) {
      // Field-wrapper case (e.g. portfoliofit's buildField): the parent holds
      // exactly this one field, so its label is unambiguous. Never grab a
      // label from a container with several fields — it would be another
      // field's label.
      var pl = el.parentElement.querySelector('label');
      if (pl) t += ' ' + pl.textContent;
    }
    t += ' ' + (el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('placeholder') || '');
    return t.replace(/\s+/g, ' ').trim();
  }
  function keyFor(el) {
    var explicit = el.getAttribute('data-simp');
    if (explicit) return explicit;
    if (el.type === 'radio' && el.name && V[el.name] != null) return el.name;
    var t = labelText(el);
    if (!t.trim()) return null;
    for (var i = 0; i < LABELS.length; i++) if (LABELS[i][1].test(t)) return LABELS[i][0];
    return null;
  }
  function fill(el, key) {
    var val = V[key];
    if (val == null || val === '') return;
    val = String(val);
    if (el.tagName === 'SELECT') {
      if (el.value) return true;
      for (var i = 0; i < el.options.length; i++) {
        var o = el.options[i];
        if (o.value.toLowerCase() === val.toLowerCase() || o.text.trim().toLowerCase() === val.toLowerCase()) {
          setNative(el, o.value);
          return true;
        }
      }
      return;
    }
    if (el.type === 'radio') {
      var group = document.querySelectorAll('input[type="radio"][name="' + el.name + '"]');
      for (var j = 0; j < group.length; j++) if (group[j].checked) return true;
      // Whole-word match, so "Male" can never select the "Female" option.
      var own = (el.value || '') + ' ' + labelText(el);
      var re = new RegExp('(^|[^a-z0-9])' + val.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^a-z0-9])', 'i');
      if (re.test(own)) { el.click(); return true; }
      return;
    }
    if (el.value && el.value.trim()) return true;
    if (el.type === 'number') { var n = parseFloat(val); if (isNaN(n)) return; val = String(n); }
    setNative(el, val);
    return true;
  }
  function pass() {
    var els = document.querySelectorAll('input, select, textarea');
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (done.has(el) || SKIP_TYPES[el.type] || el.disabled || el.readOnly) continue;
      var key = keyFor(el);
      // A select may appear before its asynchronous options. Retry after the
      // next DOM mutation until an accepted value actually exists.
      if (key && fill(el, key)) done.add(el);
    }
  }

  function start() {
    pass();
    if (typeof MutationObserver === 'undefined') return;
    var timer = null;
    var mo = new MutationObserver(function () {
      if (timer) return;
      timer = setTimeout(function () { timer = null; pass(); }, 250);
    });
    mo.observe(document.body || document.documentElement, { childList: true, subtree: true });
    setTimeout(function () { mo.disconnect(); }, OBSERVE_MS);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
