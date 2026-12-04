/* Simulation Platform — catalog of hosted simulations (one entry per app).
   This file defines the built-in simulations. Additional simulations can be
   saved in the platform admin without editing this file. It describes how each built-in is launched,
   how it receives a Session ID, and where its own admin panel lives.
   DELIBERATELY CURATED (per the owner): only the class simulations are
   listed — the practice/tool/retired apps under /lab/ (portfoliofit-testing,
   interpolation, knapsack-*, tetris) are intentionally NOT here. Entry order
   is the display order everywhere (admin table default order and student
   cards); the admin table additionally floats saved-active sims to the top.

   Fields:
     key           stable id — used in config.json / Firestore and the handoff
     title/icon/blurb   what the student card shows
     path          absolute URL path of the student-facing app
     external      full https URL when the app is hosted off stouras.com
                   (cross-origin: the localStorage handoff cannot reach it)
     session       how the app receives a Session ID:
                     'auto'    — query param, the app joins by itself
                     'prefill' — query param pre-fills the app's own join screen
                     'inapp'   — the app asks for the code on its own screen
                                 (the launch dialog copies it to the clipboard)
                     'none'    — the app has no session concept
     optionalSession  true → a Session ID is accepted but not required
     sessionParam  query parameter name for auto/prefill
     params(profile, session)  extra query params appended at launch
     seeds(profile, session)   [[localStorage key, value], …] written just
                   before launch (same-origin, so the app can read them)
     manualCopy    true → the app has its own registration/identity form the
                   platform cannot reach; the launch dialog shows the
                   student's saved details with copy buttons
     adminUrl      the app's own admin panel (null = none)
     adminAuth     'firebase' — email/password against the app's OWN Firebase
                   project; 'open' — URL param only; null — no admin panel
     adminNote     shown in the platform admin panel's consoles section
     verify        how the roster's completion ✓ for this simulation is
                   reconciled against the simulation's OWN records — present
                   for simulations with a connected completion adapter.
                   The admin panel renders one
                   "⟲ Verify from <title>" button per ACTIVE simulation that
                   has this block; simulations without one are deliberately
                   not reconciled by this panel:
                     problem-solving — private profiles exist; no adapter yet
                     ssc             — profiles link to firms; ongoing/rejoinable play
                     newsvendor      — cross-origin, another project entirely
                     jagged          — collects nothing at all
                   Fields:
                     adapter       key in window.SIMP_VERIFY (admin/verify.js)
                                   — the function that reads that project and
                                   returns who completed it, by student ID
                                   and/or e-mail (the roster join tries both;
                                   admin/match.js)
                     configGlobal  window global holding the app's PUBLIC
                                   Firebase web config, when the app publishes
                                   one as its own file (Answer Arena)
                     config        inline PUBLIC web config, for apps whose
                                   config is buried in their bundle/source —
                                   KEEP IN SYNC with the file named beside it
                                   (a Firebase web config is not a secret;
                                   access is governed by the Security Rules)
                     idNote        what the join key is on that side, shown in
                                   the button's tooltip
*/
window.SIMP_CATALOG = [
  {
    key: 'ideasearchlab', title: 'Ideation Challenge', icon: '💡',
    path: '/lab/ideasearchlab/join',
    blurb: 'Team ideation experiment: individual brainstorming, a group round and a survey — with optional AI assistance.',
    session: 'inapp',
    verify: {
      adapter: 'ideasearchlab',
      /* PUBLIC web config — keep in sync with _ideasearchlab-src/src/firebase.js */
      config: {
        apiKey: 'AIzaSyAPaJwdXmJhn8WVQDxwFZx5N5kX2loL5zY',
        authDomain: 'ideasearchlab.firebaseapp.com',
        projectId: 'ideasearchlab',
        storageBucket: 'ideasearchlab.firebasestorage.app',
        messagingSenderId: '368057681732',
        appId: '1:368057681732:web:35d8aba8d387abc364f911'
      },
      idNote: 'the student ID and email saved from the platform registration, or the simulation’s own registration for direct visitors. Verification reads completed participants in this instructor’s sessions and leaves simulation records unchanged. Conflicting identities are reported without assigning a completion.'
    },
    adminUrl: '/lab/ideasearchlab/admin/', adminAuth: 'firebase',
    adminNote: 'Use your Ideation Challenge instructor account. Platform launches carry the complete saved registration into the participant record and export. Students answer only simulation-specific questions that the platform cannot supply.'
  },
  {
    key: 'portfoliofit', title: 'PortfolioFit', icon: '🧩',
    path: '/lab/portfoliofit/',
    blurb: 'Fit project shapes into a limited portfolio under time pressure — training, main game and survey.',
    session: 'prefill', sessionParam: 'session',
    verify: {
      adapter: 'portfoliofit',
      /* PUBLIC web config — keep in sync with lab/portfoliofit/experiment.js */
      config: {
        apiKey: 'AIzaSyDO0KqhebMC2xsijmibhL_52wGfioMb0HQ',
        authDomain: 'stouras-portfoliofit-86127.firebaseapp.com',
        projectId: 'stouras-portfoliofit-86127',
        storageBucket: 'stouras-portfoliofit-86127.firebasestorage.app',
        messagingSenderId: '346443957980',
        appId: '1:346443957980:web:d5987b2a470a401e7d5619'
      },
      idNote: 'the student ID and email in the saved platform profile, or the simulation’s own registration for direct visitors, on players who submitted the final survey'
    },
    adminUrl: '/lab/portfoliofit/?admin', adminAuth: 'firebase',
    adminNote: 'Use your PortfolioFit instructor account. The complete platform registration is saved with each participant, including when the session’s registration page is disabled, and included in participant exports.'
  },
  {
    key: 'answerarena', title: 'Answer Arena', icon: '⚖️',
    path: '/lab/answerarena/',
    blurb: 'Compare two answers to everyday work tasks and pick the one you prefer.',
    session: 'prefill', sessionParam: 's', optionalSession: true,
    verify: {
      adapter: 'answerarena',
      /* the arena publishes its own config file, loaded by the admin page */
      configGlobal: 'ARENA_FIREBASE',
      idNote: 'the student ID and email in the saved platform profile, or the simulation’s own intake for direct visitors, on participants with a completed session'
    },
    adminUrl: '/lab/answerarena/?admin', adminAuth: 'firebase',
    adminNote: 'Use your Answer Arena instructor account. The complete platform registration is saved with each participant and included in exports. Without a session code students play the default configuration.'
  },
  {
    key: 'problem-solving', title: 'Problem Solving', icon: '🧠',
    path: '/lab/problem-solving/',
    blurb: 'Discover the hidden rule behind number triples, then state it and rate your confidence.',
    session: 'none',
    adminUrl: '/lab/problem-solving/?admin', adminAuth: 'open',
    adminNote: 'Public reports show anonymous gameplay. “Download CSV with registration” requires your platform instructor account and joins each response to its private platform registration. Ordinary CSV downloads remain anonymous.'
  },
  {
    key: 'ssc', title: 'Sustainable Supply Chains', icon: '🚲',
    path: '/sustainable-supply-chains/',
    blurb: 'Competing e-bike firms source components worldwide: bullwhip, logistics, tariffs, competition and ESG.',
    session: 'auto', sessionParam: 'code',
    adminUrl: '/sustainable-supply-chains/admin/', adminAuth: 'firebase',
    adminNote: 'Use your Sustainable Supply Chains instructor account and create a class in Sessions. Data shows private participant registrations linked to firms. Exports include Participants and ParticipantRounds with the full platform registration and matched firm results.'
  },
  {
    key: 'newsvendor', title: 'Newsvendor Game', icon: '📰',
    path: '/lab/newsvendor/',
    external: 'https://newsvendor-kostas.web.app/',
    blurb: 'Order inventory under uncertain demand — the classic newsvendor problem.',
    session: 'prefill', sessionParam: 'code', optionalSession: true,
    adminUrl: null, adminAuth: null,
    adminNote: 'Hosted separately on Firebase Hosting. The platform opens the game and can pass a class code; the game asks for its own player name. Full-profile transfer is not enabled for this external site.'
  },
  {
    key: 'fast-fashion', title: 'Fast Fashion Ops', icon: '👕',
    path: '/fast-fashion-simulation/',
    blurb: 'Run a fashion retailer through classroom practice and competition seasons.',
    session: 'auto', sessionParam: 'sessionCode', optionalSession: true,
    adminUrl: '/fast-fashion-simulation/admin/', adminAuth: 'firebase',
    adminNote: 'Use the Fast Fashion Ops instructor admin to create a class and review participant results. Students retain the app’s verified sign-in; their platform profile is saved with each session’s participant and included in results exports. Keep inactive until the class is ready.'
  },
  {
    key: 'search-v2', title: 'Search for Knowledge, with & without AI', icon: '🔎',
    path: '/lab/search-v2/',
    blurb: 'Search a hidden line of prizes, paying to look and paying to ask — one half with an AI you can consult, one half without.',
    session: 'auto', sessionParam: 'code',
    params: function (p, s) {
      var pid = (p && p.studentId) || 'anon';
      return {
        PROLIFIC_PID: pid,
        STUDY_ID: 'simulation-platform',
        SESSION_ID: pid + '-' + Date.now().toString(36)
      };
    },
    verify: {
      adapter: 'search-v2',
      /* PUBLIC web config — keep in sync with lab/search-v2/firebase-config.js */
      config: {
        apiKey: 'AIzaSyB5uF8XwqI8fyTuIBwQ_OPkg-VqU98H0uc',
        authDomain: 'search-with-ai-456d7.firebaseapp.com',
        projectId: 'search-with-ai-456d7',
        storageBucket: 'search-with-ai-456d7.firebasestorage.app',
        messagingSenderId: '9761548035',
        appId: '1:9761548035:web:13d1cda30bbe35aeec2b36'
      },
      idNote: 'the student ID and email in the completed run’s saved platform profile. Older records without a full profile are matched using their participant ID.'
    },
    adminUrl: '/lab/search-v2/admin/', adminAuth: 'firebase',
    adminNote: 'Use your Search instructor account. Platform launches save the complete registration with the participant and run summary, and exports include those fields alongside gameplay. Students reopening Search through an approved platform login recover their saved run in another browser without an instructor device release.'
  },
  {
    key: 'jagged', title: 'Trust the AI?', icon: '🤖',
    path: '/lab/jagged/',
    blurb: 'Trust or verify an AI that looks equally confident everywhere — but is not.',
    session: 'none',
    adminUrl: null, adminAuth: null, adminNote: 'Self-contained teaching game — no data is collected.'
  }
];
