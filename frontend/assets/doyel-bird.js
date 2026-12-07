/**
 * RimX Oriental Magpie-Robin (দোয়েল / Doyel) — Global Free-Flying Companion.
 * Flies everywhere across Home, Tool Modals, All-Tools Mega-Menu, and Admin Dashboard.
 */
(function () {
  if (window.matchMedia && window.matchMedia("(pointer: coarse)").matches) return;

  const SOUND_KEY = "rimx_bird_sound";
  const SESSION_START_KEY = "rimx_session_start";
  const NEST_STATE_KEY = "rimx_nest_state";
  const HATCH_MINUTES = 30;

  let soundEnabled = (() => {
    try { return localStorage.getItem(SOUND_KEY) !== "off"; } catch { return true; }
  })();

  let sessionStart = (() => {
    try {
      const saved = parseInt(sessionStorage.getItem(SESSION_START_KEY) || "0", 10);
      if (saved > 0) return saved;
      const now = Date.now();
      sessionStorage.setItem(SESSION_START_KEY, String(now));
      return now;
    } catch {
      return Date.now();
    }
  })();

  function loadNestState() {
    try {
      const s = JSON.parse(sessionStorage.getItem(NEST_STATE_KEY) || "null");
      if (s && typeof s.eggs === "number") return s;
    } catch {}
    return { eggs: 2, hatched: false };
  }

  function saveNestState(st) {
    try { sessionStorage.setItem(NEST_STATE_KEY, JSON.stringify(st)); } catch {}
  }

  function injectStylesAndBird() {
    if (document.getElementById("rimx-bird")) return;

    const style = document.createElement("style");
    style.textContent = `
      #rimx-bird {
        position: fixed;
        top: 0;
        left: 0;
        width: 64px;
        height: 54px;
        pointer-events: none;
        z-index: 9995;
        opacity: 0;
        will-change: transform, opacity;
        transition: opacity 0.25s ease;
      }
      #rimx-bird-inner { width: 100%; height: 100%; transform-origin: center 78%; }
      @keyframes doyel-front-wing {
        0%, 100% { transform: rotate(10deg) scaleY(1); }
        50% { transform: rotate(-56deg) scaleY(0.62); }
      }
      @keyframes doyel-back-wing {
        0%, 100% { transform: rotate(4deg) scaleY(0.95); }
        50% { transform: rotate(-68deg) scaleY(0.5); }
      }
      @keyframes doyel-perch-breathe {
        0%, 100% { transform: translateY(0px) rotate(0deg); }
        50% { transform: translateY(-1.8px) rotate(-1.5deg); }
      }
      @keyframes doyel-cocked-tail {
        0%, 100% { transform: rotate(0deg); }
        35% { transform: rotate(-16deg); }
        65% { transform: rotate(4deg); }
      }
      @keyframes doyel-land-settle {
        0% { transform: translateY(-6px) scaleY(1.06) scaleX(0.96); }
        55% { transform: translateY(2px) scaleY(0.92) scaleX(1.05); }
        100% { transform: translateY(0px) scaleY(1) scaleX(1); }
      }
      @keyframes doyel-chirp-hop {
        0%, 100% { transform: translateY(0px); }
        40% { transform: translateY(-4px) rotate(-5deg); }
      }
      @keyframes doyel-blink {
        0%, 92%, 100% { transform: scaleY(1); }
        96% { transform: scaleY(0.1); }
      }
      @keyframes doyel-note-float {
        0% { opacity: 0; transform: translate(0, 0) scale(0.6); }
        25% { opacity: 1; }
        100% { opacity: 0; transform: translate(12px, -24px) scale(1.1); }
      }
      #rimx-bird .bird-wing-front { transform-origin: 26px 26px; transition: transform 0.18s ease; }
      #rimx-bird .bird-wing-back { transform-origin: 28px 24px; opacity: 0; transition: opacity 0.15s ease; }
      #rimx-bird .bird-tail { transform-origin: 18px 30px; transition: transform 0.25s ease; }
      #rimx-bird .bird-legs { transition: transform 0.18s ease, opacity 0.18s ease; transform-origin: 29px 36px; }
      #rimx-bird .bird-eye { transform-origin: 42.5px 17.5px; animation: doyel-blink 4.2s infinite; }

      #rimx-bird.is-flying .bird-wing-front { animation: doyel-front-wing 0.115s ease-in-out infinite; }
      #rimx-bird.is-flying .bird-wing-back { opacity: 0.92; animation: doyel-back-wing 0.115s ease-in-out infinite; }
      #rimx-bird.is-flying .bird-tail { transform: rotate(28deg); }
      #rimx-bird.is-flying .bird-legs { transform: translateY(-5px) rotate(-26deg); opacity: 0.5; }

      #rimx-bird.is-landing .bird-legs { transform: translateY(1px) rotate(8deg); opacity: 1; }
      #rimx-bird.just-landed .bird-body-group { transform-origin: 29px 44px; animation: doyel-land-settle 0.32s cubic-bezier(0.22, 1, 0.36, 1); }

      #rimx-bird.is-perched .bird-body-group { transform-origin: 29px 42px; animation: doyel-perch-breathe 2.4s ease-in-out infinite; }
      #rimx-bird.is-perched .bird-tail { animation: doyel-cocked-tail 2.1s ease-in-out infinite; }
      #rimx-bird.is-chirping .bird-body-group { transform-origin: 29px 42px; animation: doyel-chirp-hop 0.26s ease-in-out 2; }

      @keyframes doyel-peck {
        0% { transform: rotate(0deg) translateY(0); }
        35% { transform: rotate(26deg) translateY(6px); }
        60% { transform: rotate(-6deg) translateY(-2px); }
        100% { transform: rotate(0deg) translateY(0); }
      }
      @keyframes poka-wiggle {
        0%, 100% { transform: translateY(0) scaleX(1) rotate(-3deg); }
        50% { transform: translateY(-1.5px) scaleX(1.08) rotate(3deg); }
      }
      @keyframes poka-eaten {
        0% { transform: scale(1); opacity: 1; }
        100% { transform: scale(0.1) translateY(-10px); opacity: 0; }
      }
      @keyframes doyel-bubble-pop {
        0% { opacity: 0; transform: translate(-50%, 6px) scale(0.85); }
        15% { opacity: 1; transform: translate(-50%, 0) scale(1); }
        85% { opacity: 1; transform: translate(-50%, -2px) scale(1); }
        100% { opacity: 0; transform: translate(-50%, -10px) scale(0.92); }
      }
      #rimx-bird.is-pecking .bird-body-group {
        transform-origin: 32px 34px;
        animation: doyel-peck 0.36s ease-in-out 1;
      }
      .rimx-poka {
        position: fixed;
        z-index: 9997;
        width: 24px;
        height: 17px;
        pointer-events: none;
        animation: poka-wiggle 0.34s ease-in-out infinite;
        filter: drop-shadow(0 2px 3px rgba(0, 0, 0, 0.28));
      }
      .rimx-poka.is-eaten {
        animation: poka-eaten 0.24s ease-out forwards;
      }
      .doyel-bubble {
        position: fixed;
        z-index: 9999;
        pointer-events: none;
        white-space: nowrap;
        padding: 4px 10px;
        border-radius: 999px;
        background: rgba(15, 23, 42, 0.92);
        color: #f8fafc;
        border: 1px solid rgba(99, 102, 241, 0.45);
        font-size: 11px;
        font-weight: 700;
        box-shadow: 0 6px 16px rgba(0, 0, 0, 0.24);
        animation: doyel-bubble-pop 2.2s ease-out forwards;
      }

      .doyel-note {
        position: fixed;
        pointer-events: none;
        z-index: 9996;
        font-size: 13px;
        font-weight: 800;
        color: #6366f1;
        text-shadow: 0 1px 4px rgba(99, 102, 241, 0.45);
        animation: doyel-note-float 0.85s ease-out forwards;
      }

      /* Cozy Realistic Tree-Branch Twig Nest in Bottom-Left Corner (no text label) */
      #rimx-nest {
        position: fixed;
        bottom: 10px;
        left: 12px;
        width: 118px;
        height: 86px;
        z-index: 9990;
        cursor: pointer;
        user-select: none;
        transition: transform 0.25s ease;
      }
      #rimx-nest:hover { transform: scale(1.04); }
      #rimx-bird.in-nest .bird-legs { opacity: 0 !important; }
      #rimx-bird.in-nest .bird-body-group {
        transform-origin: 29px 38px;
        animation: doyel-perch-breathe 2.8s ease-in-out infinite;
      }
      #rimx-bird.in-nest .bird-tail {
        animation: doyel-cocked-tail 3.2s ease-in-out infinite;
      }
      @keyframes egg-wobble {
        0%, 100% { transform: rotate(0deg); }
        25% { transform: rotate(-10deg); }
        75% { transform: rotate(10deg); }
      }
      @keyframes baby-pop {
        0% { transform: translateY(12px) scale(0.4); opacity: 0; }
        65% { transform: translateY(-4px) scale(1.08); opacity: 1; }
        100% { transform: translateY(0px) scale(1); opacity: 1; }
      }
      @keyframes baby-peep {
        0%, 100% { transform: translateY(0px); }
        50% { transform: translateY(-3px); }
      }
      #rimx-nest .nest-egg { transform-origin: center bottom; }
      #rimx-nest.is-hatching .nest-egg { animation: egg-wobble 0.22s ease-in-out infinite; }
      #rimx-nest .nest-baby { transform-origin: center bottom; }
      #rimx-nest.has-baby .nest-baby { animation: baby-pop 0.55s cubic-bezier(0.34, 1.56, 0.64, 1) forwards; }
      #rimx-nest.baby-peeping .nest-baby-inner { animation: baby-peep 0.28s ease-in-out 2; }
    `;
    document.head.appendChild(style);

    const wrap = document.createElement("div");
    wrap.id = "rimx-bird";
    wrap.setAttribute("aria-hidden", "true");
    wrap.innerHTML = `
      <div id="rimx-bird-inner">
        <svg viewBox="0 0 64 54" fill="none" xmlns="http://www.w3.org/2000/svg" class="w-full h-full drop-shadow-md">
          <g class="bird-body-group">
            <g class="bird-wing-back">
              <path d="M24 24 C28 9, 43 11, 39 24 C34 27, 27 26, 24 24 Z" fill="#0f172a"/>
              <path d="M27 21 C31 15, 38 16, 37 22" stroke="#f8fafc" stroke-width="2" stroke-linecap="round"/>
            </g>
            <g class="bird-legs">
              <path d="M27 38 L25 48 M25 48 L21.5 49.5 M25 48 L28.5 49.5" stroke="#334155" stroke-width="1.9" stroke-linecap="round"/>
              <path d="M33 38 L33 48 M33 48 L30 49.5 M33 48 L36.5 49.5" stroke="#334155" stroke-width="1.9" stroke-linecap="round"/>
            </g>
            <g class="bird-tail">
              <path d="M19 31 L4 11 L9 10 L22 27 Z" fill="#0f172a"/>
              <path d="M18 32 L7 16 L11 16 L21 30 Z" fill="#f8fafc" opacity="0.92"/>
            </g>
            <ellipse cx="30" cy="32" rx="12.5" ry="8.5" fill="#f8fafc" stroke="#cbd5e1" stroke-width="0.6"/>
            <path d="M18 29 C19 21, 29 19, 39 22 C43 24, 42 30, 36 31 C30 32, 23 32, 18 29 Z" fill="#0f172a"/>
            <circle cx="40.5" cy="18.5" r="7.4" fill="#0f172a"/>
            <path d="M35.5 14.2 C38 11.8, 43 11.8, 45.2 14.5" stroke="#38bdf8" stroke-width="1.1" stroke-linecap="round" opacity="0.45"/>
            <g class="bird-eye">
              <circle cx="42.6" cy="17.4" r="1.8" fill="#020617"/>
              <circle cx="43.2" cy="16.8" r="0.7" fill="#ffffff"/>
            </g>
            <path d="M47 17.4 L56.5 19.2 L47 21.4 Z" fill="#1e293b"/>
            <g class="bird-wing-front">
              <path d="M19 26 C24 17, 37 19, 35 29 C30 33, 21 31, 19 26 Z" fill="#0f172a"/>
              <path d="M22.5 26.5 C26.5 22.8, 32.5 23.5, 33.2 27.2 C29.5 28.6, 25 28.2, 22.5 26.5 Z" fill="#ffffff"/>
            </g>
          </g>
        </svg>
      </div>
    `;
    document.body.appendChild(wrap);

    // Inject Realistic Tree-Branch & Woven Twigs Nest (zero text label)
    const nest = document.createElement("div");
    nest.id = "rimx-nest";
    nest.title = "Doyel's Nest (Click to call Doyel • Double-click to preview hatching)";
    nest.innerHTML = `
      <svg viewBox="0 0 132 96" fill="none" xmlns="http://www.w3.org/2000/svg" class="w-full h-full drop-shadow-lg">
        <!-- Forked Tree Branch & Leafy Twigs -->
        <path d="M2 74 Q42 78 78 72 Q104 68 128 56" stroke="#5c2d0c" stroke-width="6.5" stroke-linecap="round"/>
        <path d="M2 74 Q42 78 78 72 Q104 68 128 56" stroke="#7c3f12" stroke-width="2.5" stroke-linecap="round" opacity="0.7"/>
        <path d="M84 70 Q106 76 122 82" stroke="#5c2d0c" stroke-width="3.6" stroke-linecap="round"/>
        <path d="M24 74 Q14 62 6 54" stroke="#5c2d0c" stroke-width="3" stroke-linecap="round"/>

        <!-- Natural Green Tree Leaves -->
        <path d="M12 60 C2 48, 12 38, 22 50 C19 56, 15 58, 12 60 Z" fill="#15803d"/>
        <path d="M10 58 Q15 51 20 49" stroke="#86efac" stroke-width="0.9" opacity="0.6"/>
        <path d="M22 68 C16 56, 26 48, 33 59 C29 64, 25 66, 22 68 Z" fill="#16a34a"/>
        <path d="M106 64 C112 50, 126 48, 122 62 C117 65, 111 65, 106 64 Z" fill="#15803d"/>
        <path d="M112 75 C120 68, 130 74, 123 84 C117 83, 114 79, 112 75 Z" fill="#22c55e"/>
        <path d="M98 67 C102 55, 112 53, 112 64 Z" fill="#16a34a"/>

        <!-- Back Woven Twig Rim & Hollow Nest Cup -->
        <ellipse cx="62" cy="56" rx="37" ry="13" fill="#5c2d0c"/>
        <ellipse cx="62" cy="55" rx="31" ry="9.5" fill="#3b1806"/>
        <path d="M28 53 Q46 45 64 47 Q82 45 96 54" stroke="#92400e" stroke-width="2.2" stroke-linecap="round"/>
        <path d="M32 51 Q56 44 90 52" stroke="#b45309" stroke-width="1.4" stroke-linecap="round" opacity="0.8"/>

        <!-- Realistic Speckled Pale Greenish-Blue Doyel Eggs -->
        <g id="nest-egg-group" class="nest-egg">
          <g transform="rotate(-14 53 51)">
            <ellipse cx="53" cy="51" rx="7.2" ry="9.5" fill="#bae6fd" stroke="#7dd3fc" stroke-width="0.7"/>
            <circle cx="51" cy="48" r="1" fill="#92400e" opacity="0.65"/>
            <circle cx="55" cy="51" r="1.2" fill="#78350f" opacity="0.6"/>
            <circle cx="52" cy="54" r="0.9" fill="#92400e" opacity="0.55"/>
          </g>
          <g transform="rotate(13 70 51)">
            <ellipse cx="70" cy="51" rx="7.2" ry="9.5" fill="#a7f3d0" stroke="#6ee7b7" stroke-width="0.7"/>
            <circle cx="68" cy="49" r="1.1" fill="#92400e" opacity="0.65"/>
            <circle cx="72" cy="52" r="1" fill="#78350f" opacity="0.6"/>
            <circle cx="69" cy="55" r="0.9" fill="#92400e" opacity="0.5"/>
          </g>
          <g>
            <ellipse cx="61.5" cy="52.5" rx="7.6" ry="10" fill="#cffafe" stroke="#67e8f9" stroke-width="0.75"/>
            <circle cx="59" cy="49.5" r="1.1" fill="#92400e" opacity="0.7"/>
            <circle cx="64" cy="52" r="1.3" fill="#78350f" opacity="0.6"/>
            <circle cx="61" cy="55.5" r="1" fill="#92400e" opacity="0.55"/>
            <circle cx="63" cy="47.5" r="0.85" fill="#92400e" opacity="0.55"/>
          </g>
        </g>

        <!-- Fluffy Baby Oriental Magpie-Robin (hatches after 30+ min session) -->
        <g id="nest-baby-group" class="nest-baby" style="display:none">
          <g class="nest-baby-inner">
            <path d="M46 57 L50 51 L54 56 L58 51 L62 56 L66 52 L70 57 Z" fill="#cffafe" opacity="0.9"/>
            <ellipse cx="62" cy="48" rx="11.5" ry="9.5" fill="#1e293b"/>
            <ellipse cx="63" cy="51" rx="7" ry="5" fill="#f8fafc"/>
            <path d="M53 47 Q58 44 61 48" stroke="#ffffff" stroke-width="1.8" stroke-linecap="round"/>
            <circle cx="64" cy="38" r="7.5" fill="#0f172a"/>
            <path d="M62 30 Q64 26 66 30" stroke="#334155" stroke-width="1.5" stroke-linecap="round"/>
            <circle cx="61.2" cy="37.5" r="1.7" fill="#020617"/>
            <circle cx="61.8" cy="37" r="0.65" fill="#ffffff"/>
            <circle cx="67.2" cy="37.5" r="1.7" fill="#020617"/>
            <circle cx="67.8" cy="37" r="0.65" fill="#ffffff"/>
            <path d="M64 39.5 L70 42 L64 44 Z" fill="#f59e0b"/>
          </g>
        </g>

        <!-- Woven Front Twig Nest Basket (layered natural sticks & dry grass) -->
        <path d="M25 56 C27 78, 97 78, 99 56 C86 64, 38 64, 25 56 Z" fill="#78350f"/>
        <path d="M22 57 L46 66 M30 63 L64 72 M48 67 L84 62 M68 69 L101 58" stroke="#92400e" stroke-width="2.6" stroke-linecap="round"/>
        <path d="M26 60 Q62 71 98 59" stroke="#b45309" stroke-width="2.2" stroke-linecap="round"/>
        <path d="M31 66 Q62 76 93 65" stroke="#d97706" stroke-width="1.6" stroke-linecap="round" opacity="0.78"/>
        <path d="M36 70 Q62 78 88 70" stroke="#5c2d0c" stroke-width="2.2" stroke-linecap="round"/>
        <path d="M26 62 L17 65 M97 61 L107 64 M34 69 L25 74 M90 68 L99 73" stroke="#92400e" stroke-width="1.8" stroke-linecap="round"/>
        <path d="M40 61 L56 69 M72 62 L88 68 M54 63 L70 72" stroke="#d97706" stroke-width="1.3" stroke-linecap="round" opacity="0.72"/>
      </svg>
    `;
    document.body.appendChild(nest);
  }

  document.addEventListener("DOMContentLoaded", () => {
    injectStylesAndBird();
    const bird = document.getElementById("rimx-bird");
    const birdInner = document.getElementById("rimx-bird-inner");
    const soundBtn = document.getElementById("bird-sound-toggle");
    const nestEl = document.getElementById("rimx-nest");
    const nestEggEl = document.getElementById("nest-egg-group");
    const nestBabyEl = document.getElementById("nest-baby-group");
    const nestBadgeEl = document.getElementById("rimx-nest-badge");
    if (!bird) return;

    let nestState = loadNestState();

    let audioCtx = null;
    let currentTarget = null;
    let hasSpawned = false;
    let birdX = -70;
    let birdY = 50;
    let facingLeft = false;
    let flightRaf = null;
    let chirpTimer = null;
    let roamTimer = null;
    let lastChirpAt = 0;
    let activePoka = null;
    let lastPokaAt = 0;

    const POKA_LINES = [
      "টুক! পোকাটা দারুণ মজা ছিল! 🐛😋",
      "চিউ-চিউ! তাজা পোকা খেয়ে নিলাম! ✨",
      "হুমম! মচমচে পোকা! 🐦💚",
      "আহ! পেটটা ভরে গেল! ♪",
      "আরেকটা পোকা খুঁজি! 🐛",
    ];

    function spawnPokaAt(px, py) {
      if (activePoka && activePoka.el) {
        activePoka.el.remove();
        activePoka = null;
      }
      const el = document.createElement("div");
      el.className = "rimx-poka";
      el.style.left = `${px}px`;
      el.style.top = `${py}px`;
      el.innerHTML = `
        <svg viewBox="0 0 28 18" fill="none" xmlns="http://www.w3.org/2000/svg" class="w-full h-full">
          <circle cx="6" cy="11" r="3.4" fill="#22c55e" stroke="#15803d" stroke-width="0.8"/>
          <circle cx="11.5" cy="10" r="3.8" fill="#4ade80" stroke="#15803d" stroke-width="0.8"/>
          <circle cx="17" cy="10.5" r="3.8" fill="#22c55e" stroke="#15803d" stroke-width="0.8"/>
          <circle cx="22" cy="9.5" r="4" fill="#16a34a" stroke="#14532d" stroke-width="0.8"/>
          <circle cx="23.4" cy="8.5" r="1.1" fill="#0f172a"/>
          <circle cx="23.8" cy="8.1" r="0.4" fill="#ffffff"/>
          <path d="M24 6 Q26 3 27.5 3.5 M22 5.5 Q23 2.5 24.5 2" stroke="#15803d" stroke-width="1" stroke-linecap="round"/>
          <path d="M6 14 L5 17 M11 13.5 L11 17 M16.5 14 L17 17 M21 13.5 L22 17" stroke="#14532d" stroke-width="1.1" stroke-linecap="round"/>
        </svg>
      `;
      document.body.appendChild(el);
      activePoka = { el, x: px, y: py };
      setTimeout(() => {
        if (activePoka && activePoka.el === el) {
          el.remove();
          activePoka = null;
        }
      }, 3200);
    }

    function showDoyelSpeech(x, y, text) {
      document.querySelectorAll(".doyel-bubble").forEach((b) => b.remove());
      const bubble = document.createElement("div");
      bubble.className = "doyel-bubble";
      bubble.textContent = text;
      const bx = Math.max(95, Math.min(window.innerWidth - 95, x + 32));
      const by = Math.max(10, y - 26);
      bubble.style.left = `${bx}px`;
      bubble.style.top = `${by}px`;
      document.body.appendChild(bubble);
      setTimeout(() => bubble.remove(), 2250);
    }

    function eatActivePoka(landX, landY) {
      if (!activePoka || !activePoka.el) return;
      const pokaEl = activePoka.el;
      activePoka = null;
      bird.classList.remove("is-pecking");
      void bird.offsetWidth;
      bird.classList.add("is-pecking");
      setTimeout(() => bird.classList.remove("is-pecking"), 380);

      pokaEl.classList.add("is-eaten");
      setTimeout(() => pokaEl.remove(), 260);
    }

    function syncSoundBtn() {
      if (!soundBtn) return;
      soundBtn.textContent = soundEnabled ? "🐦" : "🔇";
      soundBtn.title = soundEnabled ? "Doyel Sound ON (click to mute)" : "Doyel Sound Muted (click to unmute)";
    }
    syncSoundBtn();

    function ensureAudio() {
      if (!soundEnabled) return null;
      try {
        if (!audioCtx) {
          const Ctx = window.AudioContext || window.webkitAudioContext;
          if (Ctx) audioCtx = new Ctx();
        }
        if (audioCtx && audioCtx.state === "suspended") {
          audioCtx.resume().catch(() => {});
        }
        return audioCtx;
      } catch {
        return null;
      }
    }

    ["pointerdown", "keydown"].forEach((ev) => {
      document.addEventListener(ev, () => ensureAudio(), { once: true });
    });

    if (soundBtn) {
      soundBtn.onclick = () => {
        soundEnabled = !soundEnabled;
        try { localStorage.setItem(SOUND_KEY, soundEnabled ? "on" : "off"); } catch {}
        syncSoundBtn();
        if (soundEnabled) {
          ensureAudio();
          playDoyelSong(true);
        }
      };
    }

    function spawnMusicNote(x, y) {
      const note = document.createElement("span");
      note.className = "doyel-note";
      note.textContent = Math.random() > 0.5 ? "♪" : "♫";
      note.style.left = `${x + 40}px`;
      note.style.top = `${y - 4}px`;
      document.body.appendChild(note);
      setTimeout(() => note.remove(), 860);
    }

    function playDoyelSong(force = false) {
      const nowMs = performance.now();
      if (!force && nowMs - lastChirpAt < 420) return;
      lastChirpAt = nowMs;

      bird.classList.remove("is-chirping");
      void bird.offsetWidth;
      bird.classList.add("is-chirping");
      spawnMusicNote(birdX, birdY);
      clearTimeout(chirpTimer);
      chirpTimer = setTimeout(() => bird.classList.remove("is-chirping"), 620);

      const ctx = ensureAudio();
      if (!ctx) return;

      const scheduleChirp = () => {
        if (ctx.state !== "running") return;
        const phrases = [
          [
            { t: 0.0, d: 0.14, f: [2350, 3450, 3300], vib: 22, vol: 0.24 },
            { t: 0.16, d: 0.16, f: [3500, 2650, 2800], vib: 18, vol: 0.22 },
            { t: 0.35, d: 0.12, f: [2850, 4100, 3850], vib: 24, vol: 0.25 },
          ],
          [
            { t: 0.0, d: 0.09, f: [2150, 3250, 3150], vib: 0, vol: 0.2 },
            { t: 0.11, d: 0.2, f: [3400, 3650, 2950], vib: 20, vol: 0.25 },
            { t: 0.34, d: 0.14, f: [2600, 3950, 3600], vib: 26, vol: 0.23 },
          ],
          [
            { t: 0.0, d: 0.11, f: [2750, 3850, 3700], vib: 20, vol: 0.22 },
            { t: 0.125, d: 0.11, f: [3700, 2750, 2650], vib: 18, vol: 0.2 },
            { t: 0.25, d: 0.1, f: [2550, 3550, 3450], vib: 22, vol: 0.22 },
            { t: 0.37, d: 0.15, f: [3450, 4300, 3900], vib: 24, vol: 0.24 },
          ],
        ];
        const notes = phrases[Math.floor(Math.random() * phrases.length)];
        const baseTime = ctx.currentTime + 0.01;

        const filter = ctx.createBiquadFilter();
        filter.type = "bandpass";
        filter.frequency.setValueAtTime(3100, baseTime);
        filter.Q.setValueAtTime(1.1, baseTime);
        filter.connect(ctx.destination);

        notes.forEach((n) => {
          const start = baseTime + n.t;
          const mid = start + n.d * 0.55;
          const end = start + n.d;

          const osc = ctx.createOscillator();
          osc.type = "sine";
          osc.frequency.setValueAtTime(n.f[0], start);
          osc.frequency.exponentialRampToValueAtTime(n.f[1], mid);
          osc.frequency.exponentialRampToValueAtTime(n.f[2], end);

          const harm = ctx.createOscillator();
          harm.type = "sine";
          harm.frequency.setValueAtTime(n.f[0] * 2, start);
          harm.frequency.exponentialRampToValueAtTime(n.f[1] * 2, mid);
          harm.frequency.exponentialRampToValueAtTime(n.f[2] * 2, end);

          if (n.vib > 0) {
            const lfo = ctx.createOscillator();
            const lfoGain = ctx.createGain();
            lfo.frequency.setValueAtTime(n.vib, start);
            lfoGain.gain.setValueAtTime(55, start);
            lfo.connect(lfoGain);
            lfoGain.connect(osc.frequency);
            lfo.start(start);
            lfo.stop(end + 0.02);
          }

          const gain = ctx.createGain();
          gain.gain.setValueAtTime(0.0001, start);
          gain.gain.exponentialRampToValueAtTime(n.vol, start + 0.022);
          gain.gain.setValueAtTime(n.vol * 0.85, end - 0.03);
          gain.gain.exponentialRampToValueAtTime(0.0001, end);

          const harmGain = ctx.createGain();
          harmGain.gain.value = 0.08;

          osc.connect(gain);
          harm.connect(harmGain);
          harmGain.connect(gain);
          gain.connect(filter);

          osc.start(start);
          harm.start(start);
          osc.stop(end + 0.02);
          harm.stop(end + 0.02);
        });
      };

      if (ctx.state === "suspended") {
        ctx.resume().then(scheduleChirp).catch(() => {});
      } else {
        scheduleChirp();
      }
    }

    // Sweet higher-pitched baby Doyel "peep-peep-cheep!" sound
    function playBabyDoyelChirp() {
      if (nestEl) {
        nestEl.classList.remove("baby-peeping");
        void nestEl.offsetWidth;
        nestEl.classList.add("baby-peeping");
        const nr = nestEl.getBoundingClientRect();
        const note = document.createElement("span");
        note.className = "doyel-note";
        note.style.color = "#f59e0b";
        note.textContent = "♪ ♥";
        note.style.left = `${nr.left + 52}px`;
        note.style.top = `${nr.top + 4}px`;
        document.body.appendChild(note);
        setTimeout(() => note.remove(), 860);
      }

      const ctx = ensureAudio();
      if (!ctx) return;

      const scheduleBaby = () => {
        if (ctx.state !== "running") return;
        const peeps = [
          { t: 0.0, d: 0.07, f0: 4100, f1: 5200 },
          { t: 0.1, d: 0.07, f0: 4300, f1: 5400 },
          { t: 0.21, d: 0.1, f0: 4000, f1: 5600 },
        ];
        const base = ctx.currentTime + 0.01;
        peeps.forEach((p) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = "sine";
          osc.frequency.setValueAtTime(p.f0, base + p.t);
          osc.frequency.exponentialRampToValueAtTime(p.f1, base + p.t + p.d);
          gain.gain.setValueAtTime(0.0001, base + p.t);
          gain.gain.exponentialRampToValueAtTime(0.22, base + p.t + 0.014);
          gain.gain.exponentialRampToValueAtTime(0.0001, base + p.t + p.d);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(base + p.t);
          osc.stop(base + p.t + p.d + 0.01);
        });
      };

      if (ctx.state === "suspended") {
        ctx.resume().then(scheduleBaby).catch(() => {});
      } else {
        scheduleBaby();
      }
    }

    function updateNestUI() {
      if (!nestEl || !nestEggEl || !nestBabyEl) return;
      const mins = Math.floor((Date.now() - sessionStart) / 60000);
      if (nestState.hatched) {
        nestEggEl.style.display = "none";
        nestBabyEl.style.display = "block";
        nestEl.classList.add("has-baby");
        nestEl.classList.remove("is-hatching");
        nestEl.title = `Baby Oriental Magpie-Robin hatched! (Click to hear baby peep)`;
      } else {
        nestEggEl.style.display = "block";
        nestBabyEl.style.display = "none";
        const left = Math.max(0, HATCH_MINUTES - mins);
        nestEl.title = `Doyel's Nest • ${nestState.eggs} egg(s) • Hatches in ${left}m (Double-click to preview hatch)`;
      }
    }

    function flyIntoNest(playSong = true) {
      if (!nestEl) return;
      const r = nestEl.getBoundingClientRect();
      currentTarget = nestEl;
      // Snuggle right down inside the woven twig nest cup like a real brooding bird!
      const nestX = r.left + 26;
      const nestY = r.top + 8;
      flyToPoint(nestX, nestY, true, true, playSong);
    }

    function triggerHatching() {
      if (nestState.hatched) {
        playBabyDoyelChirp();
        return;
      }
      nestState.eggs = Math.max(2, nestState.eggs);
      if (nestEl) nestEl.classList.add("is-hatching");
      updateNestUI();

      setTimeout(() => {
        nestState.hatched = true;
        saveNestState(nestState);
        updateNestUI();
        playBabyDoyelChirp();
        if (window.PDFSuiteUtils && window.PDFSuiteUtils.showToast) {
          window.PDFSuiteUtils.showToast("🐣 A baby Oriental Magpie-Robin hatched in the nest!", "success");
        }
        flyIntoNest(true);
      }, 1200);
    }

    function onTaskComplete() {
      if (!nestEl) return;
      flyIntoNest(true);
      setTimeout(() => {
        if (!nestState.hatched) {
          nestState.eggs = Math.max(2, nestState.eggs + 1);
          saveNestState(nestState);
          updateNestUI();
          const elapsedMins = (Date.now() - sessionStart) / 60000;
          if (elapsedMins >= HATCH_MINUTES) {
            triggerHatching();
          }
        } else {
          playBabyDoyelChirp();
        }
      }, 750);
    }

    window.RimxDoyel = {
      onTaskComplete,
      hatchNow: triggerHatching,
    };

    if (nestEl) {
      nestEl.onclick = () => {
        if (nestState.hatched) {
          playBabyDoyelChirp();
        } else {
          flyIntoNest(true);
        }
      };
      nestEl.ondblclick = () => {
        if (!nestState.hatched) {
          triggerHatching();
        } else {
          playBabyDoyelChirp();
        }
      };
    }

    // Check session time every 15s: auto-hatch when 30+ minutes elapsed and egg exists!
    updateNestUI();
    setInterval(() => {
      updateNestUI();
      const elapsedMins = (Date.now() - sessionStart) / 60000;
      if (nestState.eggs > 0 && !nestState.hatched && elapsedMins >= HATCH_MINUTES) {
        triggerHatching();
      } else if (nestState.hatched && Math.random() < 0.35) {
        playBabyDoyelChirp();
      }
    }, 15000);

    function applyPose(x, y, tiltDeg, faceL) {
      bird.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
      if (birdInner) {
        birdInner.style.transform = `scaleX(${faceL ? -1 : 1}) rotate(${tiltDeg.toFixed(1)}deg)`;
      }
    }

    function flyToPoint(targetX, targetY, perchAfter = true, sitInNest = false, playSong = true) {
      if (flightRaf) cancelAnimationFrame(flightRaf);

      const clampedX = Math.max(8, Math.min(window.innerWidth - 72, targetX));
      const clampedY = Math.max(0, Math.min(window.innerHeight - 54, targetY));

      if (!hasSpawned) {
        hasSpawned = true;
        birdX = -68;
        birdY = Math.max(40, clampedY - 120);
      }

      const startX = birdX;
      const startY = birdY;
      const dx = clampedX - startX;
      const dy = clampedY - startY;
      const dist = Math.hypot(dx, dy);
      facingLeft = dx < 0;

      const arcLift = Math.min(140, Math.max(45, dist * 0.28));
      const ctrlX = (startX + clampedX) / 2;
      const ctrlY = Math.max(6, Math.min(startY, clampedY) - arcLift);

      const duration = Math.min(920, Math.max(420, dist * 0.92));
      const startTime = performance.now();

      bird.classList.remove("is-perched", "just-landed", "is-landing", "in-nest");
      bird.classList.add("is-flying");
      bird.style.opacity = "1";

      function step(now) {
        const rawT = Math.min(1, (now - startTime) / duration);
        const t = rawT < 0.5 ? 2 * rawT * rawT : 1 - Math.pow(-2 * rawT + 2, 2) / 2;
        const inv = 1 - t;
        const x = inv * inv * startX + 2 * inv * t * ctrlX + t * t * clampedX;
        const y = inv * inv * startY + 2 * inv * t * ctrlY + t * t * clampedY;

        const vx = 2 * inv * (ctrlX - startX) + 2 * t * (clampedX - ctrlX);
        const vy = 2 * inv * (ctrlY - startY) + 2 * t * (clampedY - ctrlY);
        let pitch = Math.atan2(vy, Math.abs(vx) + 1) * (180 / Math.PI);
        pitch = Math.max(-22, Math.min(18, pitch * 0.6));

        if (perchAfter && rawT > 0.78) {
          bird.classList.add("is-landing");
          const flare = (rawT - 0.78) / 0.22;
          pitch = pitch * (1 - flare) - 10 * flare * (1 - flare);
        }

        birdX = x;
        birdY = y;
        applyPose(x, y, pitch, facingLeft);

        if (rawT < 1) {
          flightRaf = requestAnimationFrame(step);
        } else {
          flightRaf = null;
          bird.classList.remove("is-flying", "is-landing");
          bird.classList.add("is-perched", "just-landed");
          if (sitInNest) {
            bird.classList.add("in-nest");
            facingLeft = false;
          }
          applyPose(clampedX, clampedY, 0, facingLeft);
          setTimeout(() => bird.classList.remove("just-landed"), 340);
          if (!sitInNest && activePoka) {
            eatActivePoka(clampedX, clampedY);
          }
          if (playSong) playDoyelSong();
        }
      }

      flightRaf = requestAnimationFrame(step);
    }

    function flyToElement(el) {
      const rect = el.getBoundingClientRect();
      if (rect.width < 20 || rect.height < 14) return;
      const isHeader = !!el.closest("header");
      const tx = rect.left + Math.min(rect.width * 0.48, Math.max(8, rect.width - 52));
      const ty = isHeader ? Math.max(0, rect.top - 34) : Math.max(4, rect.top - 46);

      // Spawn a cute crawling bug (poka) on the target section/card for Doyel to swoop in & eat!
      const nowMs = performance.now();
      if (!isHeader && nowMs - lastPokaAt > 2800) {
        lastPokaAt = nowMs;
        const goingLeft = tx < birdX;
        const pokaX = Math.max(12, Math.min(window.innerWidth - 32, goingLeft ? tx + 2 : tx + 44));
        const pokaY = Math.max(10, Math.min(window.innerHeight - 24, ty + 34));
        spawnPokaAt(pokaX, pokaY);
      }

      flyToPoint(tx, ty, true, false, true);
    }

    const PERCH_SELECTORS =
      ".rimx-card, .rimx-info-card, .rimx-mega-item, .rimx-hero h1, .rimx-hero p, .rimx-hero button, #tool-search, header nav a, header nav button, header .rimx-logo, #tool-modal-dialog > div:first-child, #dashboard-section .grid > div, #login-section .rounded-3xl";

    // Calm, natural behavior: returns peacefully to its nest after 14s idle (no erratic flying!)
    function scheduleFreeRoam(delayMs = 14000) {
      clearTimeout(roamTimer);
      roamTimer = setTimeout(() => {
        if (currentTarget !== nestEl) {
          flyIntoNest(false);
        }
      }, delayMs);
    }

    // On page load, swoop smoothly from the left and snuggle right into the twig nest!
    setTimeout(() => flyIntoNest(false), 450);

    // Fly calmly to any hovered card, hero element, nav tab, or modal header
    document.addEventListener("mouseover", (e) => {
      const target = e.target.closest(PERCH_SELECTORS);
      if (target && target !== currentTarget) {
        currentTarget = target;
        flyToElement(target);
        scheduleFreeRoam(14000);
      }
    });

    // When switching tabs/opening a modal, immediately swoop over to its top edge!
    document.addEventListener("click", (e) => {
      if (e.target.closest("[data-tool], [data-open-tool], [data-mega-tool], #all-tools-btn")) {
        setTimeout(() => {
          const modal = document.getElementById("tool-modal");
          if (modal && !modal.classList.contains("hidden")) {
            const dialog = document.getElementById("tool-modal-dialog");
            if (dialog) {
              const r = dialog.getBoundingClientRect();
              currentTarget = dialog;
              flyToPoint(r.left + r.width * 0.65, Math.max(8, r.top - 44), true);
            }
          }
        }, 120);
      }
    });

    // Keep perched smoothly on scroll
    window.addEventListener("scroll", () => {
      if (!currentTarget || flightRaf) return;
      const rect = currentTarget.getBoundingClientRect();
      if (rect.top < 50 || rect.top > window.innerHeight) {
        currentTarget = null;
        scheduleFreeRoam(400);
        return;
      }
      birdX = Math.max(12, Math.min(window.innerWidth - 72, rect.left + rect.width * 0.42));
      birdY = Math.max(8, rect.top - 46);
      applyPose(birdX, birdY, 0, facingLeft);
    }, { passive: true });
  });
})();
