import { LEVEL_TIME, TOTAL_LEVELS, BOSS_LEVELS, AUTO_ATTACK_MODES, AUTO_ATTACK_LABELS, ROCK_DAMAGE } from "./constants.js";
import { rand, norm } from "./utils.js";
import { els, canvas, shell, state } from "./state.js";
import { isEnabled, getPlayerIP, getStoredName, storeName, fetchLeaderboard, fetchSentinels, submitScore, submitSentinelScore, startSession, isMySub, checkNameStatus, registerPublicKey, rotateDeviceKey, isGuestName, generateGuestName, TOP_N } from "./leaderboard.js";
import { authReady, linkGoogle, googleStatus } from "./auth.js";
import { generateIdentity } from "./identity.js";
import { resize, updateMoon, addEarthDamage, earthTexture } from "./world.js";
import { resolveRockCollisions, integrateRock } from "./physics.js";
import { spawnRock, spawnBoss, markArenaState, isOutsideArena, bounceFromMoon, clearRock, applyMagneticPull, applyStarnetField, hitRock, predictPath, updateCatastropheCompanions, spawnMagneticCompanions } from "./rocks.js";
import { activateHazardEvent, deactivateHazardEvent } from "./hazards.js";
import { shoot, fireLaser, useStarnet, applyBlasterHoming, autoAttack } from "./weapons.js";
import { draw, addCometTrail, addBurst } from "./render.js";
import { updateHud, selectWeapon, lockWeapon, unlockWeapon, lockAllWeapons } from "./hud.js";
import { tutorialTick, startCombat, startRockTypes, tutEndStartMission, tutEndGoToRocks, tutEndGoToHowToPlay, tutEndBackToTutorials, isInActiveTutorial, exitActiveTutorial } from "./tutorial.js";
import { missionControl } from "./mission-control.js";

function buildHazardSchedule() {
  const pool = ["meteor", "solar", "moon", "gravity", "meteor", "moon"];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  // null at levels 1, 2, 5 (boss), 10 (boss); hazards at 3, 4, 6, 7, 8, 9
  return [null, null, pool[0], pool[1], null, pool[2], pool[3], pool[4], pool[5], null];
}

export function resetGame() {
  state.level = 1;
  state.levelClock = LEVEL_TIME;
  state.hazardSchedule = buildHazardSchedule();
  state.spawnClock = 2.5;
  state.damage = 0;
  state.score = 0;
  state.hitsCleared = 0;
  state.starnet = 2;
  state.blasterCooldown = 0;
  state.selectedWeapon = "deflector";
  state.earthSpin = 0;
  state.shake = 0;
  state.projectiles = [];
  state.rocks = [];
  state.particles = [];
  state.lasers = [];
  state.starnetEffects = [];
  state.floatingTexts = [];
  state.starnetRingLife = 0;
  state.starnetActivationId = 0;
  state.nextDamageStarnet = 10;
  state.burnSites = [];
  state.impactLog = [];
  state.friendlyFire = false;
  state.totalShots = 0;
  state.missedShots = 0;
  state.rockStats = {
    normal:   { destroyed: 0, deflected: 0 },
    comet:    { destroyed: 0, deflected: 0 },
    armored:  { destroyed: 0, deflected: 0 },
    magnetic: { destroyed: 0, deflected: 0 },
    healing:  { captured: 0 },
    boss:     { destroyed: 0 },
  };
  state.impactMemory.length = 0;
  state.moonPulse = 0;
  state.moonShieldLife = 0;
  state.hazardEvent = null;
  state.gravityMultiplier = 1;
  state.moonSpeedMultiplier = 1;
  state.spawnRateMultiplier = 1;
  state.blasterDisabled = false;
  state.bossActive = false;
  state.levelTransitioning = false;
  state.levelTransitionClock = 0;
  state.hazardBanner = null;
  state.autoAttackMode = AUTO_ATTACK_MODES[0];
  state.sessionId = null; // will be set async below
  state.endlessSiege = false;
  state.endlessSiegeTime = 0;
  state.running = true;
  state.paused = false;
  els.pauseBtn.innerHTML = "⏸︎";
  els.pauseBtn.title = "Pause";
  els.pauseBtn.classList.remove("is-paused");
  selectWeapon("deflector");
  els.tutorialOverlay.classList.remove("show");
  els.tutorialSelectOverlay.classList.remove("show");
  els.tutEndScreen?.classList.remove("show");
  els.rockEntryScreen?.classList.remove("show");
  document.getElementById("endScreen")?.classList.remove("show");
  document.getElementById("eternalGuardianOverlay")?.classList.remove("show");
  els.overlay.classList.remove("show");

  // Register a server-side session so the score submission can be validated.
  // Non-blocking: if this fails the score simply won't be accepted server-side.
  // The session is owned by the player's anonymous Auth UID, which also drives
  // rate limiting — guests and registered players use the identical path now.
  if (isEnabled() && state.playerName) {
    startSession().then(id => { state.sessionId = id; }).catch(() => {});
  }
}

export function pauseNormalSpawning() {
  state.spawnClock = 999999;
}

export function setTutorialMode(on) {
  state.tutorialMode = on;
  if (on) {
    lockAllWeapons();
  } else {
    unlockWeapon("deflector");
    unlockWeapon("blaster");
    unlockWeapon("starnet");
  }
}

export function spawnScriptedRock(type, angleOverride, slow = false, levelOverride = null, fullSpeed = false) {
  const level = type === "boss" ? 5 : (levelOverride ?? 2);
  const angle = angleOverride !== undefined ? angleOverride : Math.random() * Math.PI * 2;
  const side = Math.cos(angle) < 0 ? -1 : 1;
  const margin = type === "boss" ? state.earth.r * 0.22 : (state.tutorialMode ? 120 : 34);
  const pos = state.tutorialMode
    ? {
        x: side < 0 ? -margin : state.w + margin,
        y: state.earth.y + Math.sin(angle) * state.earth.r * 1.2,
      }
    : (() => {
        const dir = { x: Math.cos(angle), y: Math.sin(angle) };
        const candidates = [];
        if (dir.x > 0) candidates.push((state.w - state.earth.x) / dir.x);
        if (dir.x < 0) candidates.push((0 - state.earth.x) / dir.x);
        if (dir.y > 0) candidates.push((state.h - state.earth.y) / dir.y);
        if (dir.y < 0) candidates.push((0 - state.earth.y) / dir.y);
        const edgeDistance = Math.min(...candidates.filter(d => d > 0));
        return {
          x: state.earth.x + dir.x * (edgeDistance + margin),
          y: state.earth.y + dir.y * (edgeDistance + margin),
        };
      })();
  const target = state.tutorialMode
    ? { x: state.earth.x - side * state.earth.r * 0.38, y: state.earth.y + Math.sin(angle) * state.earth.r * 0.24 }
    : state.earth;
  const targetAngle = Math.atan2(target.y - pos.y, target.x - pos.x);
  const speedMult = fullSpeed ? 1 : (state.tutorialMode ? (slow ? 0.24 : 0.36) : (slow ? 0.45 : 1));
  const speed = (type === "comet" ? 140 : 92) * speedMult;
  const r = type === "comet" ? 8 : type === "healing" ? 10 + level * 2 : type === "magnetic" ? 19 : 7 + level * 4;

  const rock = {
    x: pos.x, y: pos.y,
    vx: Math.cos(targetAngle) * speed,
    vy: Math.sin(targetAngle) * speed,
    level,
    rockType: type,
    breakCount: 0, r,
    seed: Math.random() * 999,
    cleared: false, deflected: false,
    spiral: false, enteredArena: false,
    earthSeeking: false, path: [], pathClock: 0,
    armorHits: 0, deflectorHits: 0, cracked: false,
    starnetActivationId: 0, starnetOrigin: null,
    starnetHit: false, lastStarnetDistance: 0,
  };
  state.rocks.push(rock);
  if (type === "magnetic" && !state.tutorialMode) spawnMagneticCompanions(rock);
}

function enterEndlessSiege() {
  state.endlessSiege = true;
  state.endlessSiegeTime = 0;
  state.paused = false;
  state.levelClock = 999999;
  state.level = 9;
  state.spawnClock = 2.5;
  state.spawnRateMultiplier = 1;
  deactivateHazardEvent();
  state.hazardBanner = { text: "ENDLESS SIEGE — HOLD THE LINE", timeLeft: 4, color: "rgba(80, 0, 140, 0.92)" };
}

function nextLevel() {
  if (state.level >= TOTAL_LEVELS && !state.endlessSiege) {
    state.paused = true;
    document.getElementById("eternalGuardianOverlay")?.classList.add("show");
    return;
  }
  if (state.endlessSiege) {
    state.spawnClock = 2.5;
    return;
  }
  state.level += 1;
  state.levelClock = LEVEL_TIME;
  deactivateHazardEvent();

  const hazardType = state.hazardSchedule[state.level - 1];
  if (hazardType) activateHazardEvent(hazardType);

  const isBoss = BOSS_LEVELS.has(state.level);
  const bannerText = isBoss ? `LEVEL ${state.level} — CATASTROPHE INCOMING!` : `LEVEL ${state.level}`;
  state.hazardBanner = {
    text: bannerText,
    timeLeft: 3.5,
    color: isBoss ? undefined : "rgba(10, 70, 150, 0.90)",
  };
  state.levelTransitioning = true;
  state.levelTransitionClock = 3;
  state.spawnClock = 99999;
}

function finishLevelTransition() {
  state.levelTransitioning = false;
  if (BOSS_LEVELS.has(state.level)) {
    state.bossActive = true;
    for (let i = 0; i < 2; i += 1) spawnRock();
    spawnBoss();
  } else {
    const count = Math.min(4, Math.ceil(state.level / 2) + 1);
    for (let i = 0; i < count; i += 1) spawnRock();
  }
  state.spawnClock = 2.5;
}

let endLbRows = null;
let _submitChain = null;

const COUNTRY_CENTROIDS = {
  "United States":         [37,  -98],
  "Canada":                [61,  -96],
  "Mexico":                [23, -102],
  "Brazil":                [-10, -53],
  "Argentina":             [-38, -63],
  "United Kingdom":        [54,   -2],
  "France":                [46,    2],
  "Spain":                 [40,   -4],
  "Germany":               [51,   10],
  "Italy":                 [43,   12],
  "Russia":                [62,  100],
  "Turkey":                [39,   35],
  "Egypt":                 [27,   30],
  "Nigeria":               [9,     8],
  "South Africa":          [-29,  25],
  "Saudi Arabia":          [24,   45],
  "India":                 [21,   78],
  "China":                 [35,  105],
  "Japan":                 [38,  138],
  "Indonesia":             [-2,  118],
  "Australia":             [-27, 133],
  "Arctic sector":         [80,    0],
  "Antarctic sector":      [-80,   0],
  "Atlantic Ocean sector": [0,   -30],
  "Indian Ocean sector":   [0,    75],
  "Pacific Ocean sector":  [0,  -150],
};

function drawWorldMap() {
  const mapCanvas = document.getElementById("worldMapCanvas");
  if (!mapCanvas) return;
  const W = mapCanvas.width;
  const H = mapCanvas.height;
  const mCtx = mapCanvas.getContext("2d");

  mCtx.fillStyle = "#07111f";
  mCtx.fillRect(0, 0, W, H);

  if (earthTexture.complete && earthTexture.naturalWidth) {
    mCtx.drawImage(earthTexture, 0, 0, W, H);
    mCtx.fillStyle = "rgba(0,0,0,0.38)";
    mCtx.fillRect(0, 0, W, H);
  }

  const hitCounts = {};
  for (const e of state.impactLog) {
    hitCounts[e.country] = (hitCounts[e.country] || 0) + 1;
  }

  for (const [country, count] of Object.entries(hitCounts)) {
    const centroid = COUNTRY_CENTROIDS[country];
    if (!centroid) continue;
    const [lat, lon] = centroid;
    const x = ((lon + 180) / 360) * W;
    const y = ((90 - lat) / 180) * H;

    const r = Math.min(4 + count * 1.5, 9);
    mCtx.beginPath();
    mCtx.arc(x, y, r, 0, Math.PI * 2);
    mCtx.fillStyle = count > 2 ? "#ff2020" : "#ff6060";
    mCtx.fill();
    mCtx.strokeStyle = "rgba(255,220,200,0.9)";
    mCtx.lineWidth = 1;
    mCtx.stroke();

    const label = country.replace(" Ocean sector", "").replace(" sector", "");
    mCtx.font = "bold 8px sans-serif";
    mCtx.lineWidth = 2.5;
    mCtx.strokeStyle = "rgba(0,0,0,0.85)";
    mCtx.strokeText(label, x + r + 3, y + 3);
    mCtx.fillStyle = "#fff";
    mCtx.fillText(label, x + r + 3, y + 3);
  }

  if (!Object.keys(hitCounts).length) {
    mCtx.font = "11px sans-serif";
    mCtx.fillStyle = "rgba(180,200,220,0.4)";
    mCtx.textAlign = "center";
    mCtx.fillText("No impact zones recorded", W / 2, H / 2);
    mCtx.textAlign = "left";
  }
}

// Guests only submit if their score/time would actually land in the visible
// top TOP_N — named players keep the existing personal-best-beats-server-
// side-check behavior regardless of rank (see the design doc).
function qualifiesForTopN(rows, value, key) {
  return rows.length < TOP_N || value > (rows[rows.length - 1]?.[key] ?? 0);
}

function endGame(message) {
  state.running = false;
  deactivateHazardEvent();
  state.bossActive = false;

  const accuracy = state.totalShots > 0
    ? Math.round(100 * (state.totalShots - state.missedShots) / state.totalShots)
    : 100;

  const typeLabels = { normal: "Normal", comet: "Comet", armored: "Armored", magnetic: "Magnetic", healing: "Healing", boss: "Catastrophe" };
  const isSiege = state.endlessSiege;
  const siegeTime = state.endlessSiegeTime;
  document.getElementById("endTitle").textContent = state.damage >= 100 ? "Earth Lost" : "Mission Complete";
  document.getElementById("endMsg").textContent = message;
  document.getElementById("endScore").textContent = `Score: ${state.score.toLocaleString()}`;
  document.getElementById("endLevel").textContent = isSiege
    ? `Survived: ${fmtSiegeTime(siegeTime)}`
    : `Level: ${state.level}`;
  document.getElementById("endAccuracy").textContent = `${accuracy}%`;
  document.getElementById("statsRockBody").innerHTML = Object.entries(state.rockStats).map(([type, s]) => {
    if (type === "boss") return "";
    if (type === "healing") return `<tr><td>${typeLabels[type]}</td><td colspan="2" style="text-align:center">${s.captured} captured</td></tr>`;
    return `<tr><td>${typeLabels[type]}</td><td>${s.destroyed}</td><td>${s.deflected}</td></tr>`;
  }).join("");
  drawWorldMap();

  endLbRows = null;
  _submitChain = null;
  document.getElementById("endLeaderboard").style.display = "none";
  document.getElementById("endLbList").innerHTML = '<div class="lb-loading">Loading…</div>';
  const lbStatusEl = document.getElementById("endLbStatus");
  if (lbStatusEl) lbStatusEl.textContent = "";

  els.tutorialOverlay.classList.remove("show");
  document.getElementById("endScreen").classList.add("show");

  const score = state.score;
  const level = state.level;
  const name  = state.playerName;
  const guest = isGuestName(name);
  const ip    = guest ? "anonymous" : state.playerIP;

  const doFetch = async () => {
    endLbRows = await fetchLeaderboard();
    const lbEl = document.getElementById("endLeaderboard");
    if (lbEl && lbEl.style.display !== "none") {
      renderLbRows(endLbRows, document.getElementById("endLbList"));
    }
  };

  const setLbStatus = (result) => {
    if (!lbStatusEl || !isEnabled()) return;
    if (!result) { lbStatusEl.textContent = ""; return; }
    if (result.inserted) {
      lbStatusEl.textContent = "Personal best saved to leaderboard.";
    } else if (result.reason === "not_beaten") {
      lbStatusEl.textContent = "Score didn't beat your personal best — not saved.";
    } else if (result.reason === "name_taken") {
      lbStatusEl.textContent = "Name is registered to a different device.";
    } else if (result.reason === "no_ip" || result.reason === "missing_signature" || result.reason === "invalid_key" || result.reason === "signature_invalid" || result.reason === "unregistered_player" || result.reason === "key_mismatch" || result.reason === "unauthenticated") {
      lbStatusEl.textContent = "Couldn't verify identity — score not saved.";
    } else if (result.reason === "too_fast") {
      lbStatusEl.textContent = "Score rejected: game session too short.";
    } else if (result.reason === "score_implausible") {
      lbStatusEl.textContent = "Score rejected: exceeds level maximum.";
    } else if (["no_session", "invalid_session", "session_used", "session_ip_mismatch", "session_owner_mismatch"].includes(result.reason)) {
      lbStatusEl.textContent = "Score rejected: session invalid.";
    }
  };

  if (isSiege && name) {
    const attempt = guest
      ? fetchSentinels().then(rows => qualifiesForTopN(rows, Math.floor(siegeTime), "survival_seconds")
          ? submitSentinelScore(name, Math.floor(siegeTime), state.sessionId)
          : null)
      : submitSentinelScore(name, Math.floor(siegeTime), state.sessionId);
    _submitChain = attempt.then(result => {
      if (lbStatusEl && isEnabled() && result) {
        lbStatusEl.textContent = result.inserted
          ? "Survival time saved to Wall of Sentinels."
          : result.reason === "not_beaten"
            ? "Didn't beat your best siege time — not saved."
            : "Couldn't save siege time.";
      }
      return doFetch();
    });
  } else if (!isSiege && name && score > 0) {
    const attempt = guest
      ? fetchLeaderboard().then(rows => qualifiesForTopN(rows, score, "score")
          ? submitScore(name, score, level, ip, accuracy, state.sessionId)
          : null)
      : submitScore(name, score, level, ip, accuracy, state.sessionId);
    _submitChain = attempt.then(result => {
      if (result) setLbStatus(result);
      return doFetch();
    });
  } else {
    _submitChain = doFetch();
  }
}

function fmtSiegeTime(secs) {
  const m = Math.floor(secs / 60).toString().padStart(2, "0");
  const s = Math.floor(secs % 60).toString().padStart(2, "0");
  return `${m}:${s}`;
}

function update(dt) {
  updateMoon(dt);
  if (!state.running) return;

  if (state.hazardEvent) {
    state.hazardEvent.timeLeft -= dt;
    if (state.hazardEvent.timeLeft <= 0) deactivateHazardEvent();
  }
  if (state.hazardBanner) {
    state.hazardBanner.timeLeft -= dt;
    if (state.hazardBanner.timeLeft <= 0) state.hazardBanner = null;
  }

  if (!state.bossActive) state.levelClock -= dt;
  state.moonPulse = Math.max(0, state.moonPulse - dt);
  state.moonShieldLife = Math.max(0, state.moonShieldLife - dt);
  state.blasterCooldown = Math.max(0, state.blasterCooldown - dt);
  state.earthSpin += dt * 0.22;
  state.spawnClock -= dt;
  state.starnetRingLife = Math.max(0, state.starnetRingLife - dt);
  if (state.starnetRingLife > 0) {
}
  state.shake = Math.max(0, state.shake - dt);

  for (const hit of state.impactMemory) hit.ttl -= dt;
  while (state.impactMemory.length && state.impactMemory[0].ttl <= 0) state.impactMemory.shift();

  if (state.spawnClock <= 0) {
    spawnRock();
    const baseInterval = Math.max(1.0, 2.8 - state.level * 0.14);
    state.spawnClock = baseInterval / state.spawnRateMultiplier;
  }

  applyMagneticPull(dt);
  updateCatastropheCompanions(dt);

  for (const projectile of state.projectiles) {
    applyBlasterHoming(projectile, dt);
    projectile.x += projectile.vx * dt;
    projectile.y += projectile.vy * dt;
    projectile.life -= dt;

    if (Math.hypot(projectile.x - state.earth.x, projectile.y - state.earth.y) < state.earth.r) {
      addEarthDamage(projectile.type === "blaster" ? 3 : 1, projectile);
      projectile.life = -1;
      addBurst(projectile.x, projectile.y, "#ff6e7b", 8);
    }
  }

  for (const rock of state.rocks) {
    if (rock.cleared) continue;
    integrateRock(rock, dt);
    markArenaState(rock);

    if (rock.rockType === "comet") addCometTrail(rock);

    rock.pathClock -= dt;
    if (rock.pathClock <= 0) {
      predictPath(rock);
      rock.pathClock = 0.28;
    }
    applyStarnetField(rock);
    if (rock.cleared) continue;

    if (Math.hypot(rock.x - state.earth.x, rock.y - state.earth.y) < state.earth.r + rock.r * 0.45) {
      if (rock.rockType === "boss") {
        const bossDmg = rock.cracked ? 25 : 50;
        addEarthDamage(bossDmg, rock);
        state.bossActive = false;
        state.floatingTexts.push({ x: rock.x, y: rock.y - 10, text: `-${bossDmg} HP`, life: 1.6, maxLife: 1.6, vy: -45, color: "#cc44ff" });
      } else if (rock.rockType !== "healing") {
        const baseDmg = ROCK_DAMAGE[rock.level];
        const dmg = (rock.rockType === "armored" && rock.cracked) ? Math.ceil(baseDmg * 0.5) : baseDmg;
        addEarthDamage(dmg, rock);
        const impactColor = { comet: "#88eeff", armored: "#c8c8b4", magnetic: "#c070ff" }[rock.rockType] || "#ff8866";
        state.floatingTexts.push({ x: rock.x, y: rock.y - 10, text: `-${dmg} HP`, life: 1.4, maxLife: 1.4, vy: -40, color: impactColor });
      }
      clearRock(rock, true, true);
    } else if (rock.rockType !== "boss" && Math.hypot(rock.x - state.moon.x, rock.y - state.moon.y) < state.moon.r + rock.r * 0.4) {
      bounceFromMoon(rock);
    } else if (isOutsideArena(rock)) {
      if (rock.deflected) clearRock(rock, false);
      else rock.cleared = true;
    }
  }
  resolveRockCollisions();

  for (const projectile of state.projectiles) {
    if (projectile.life <= 0) continue;
    for (const rock of state.rocks) {
      if (rock.cleared) continue;
      const hitRadius = rock.r * 1.25 + projectile.r;
      if (Math.hypot(projectile.x - rock.x, projectile.y - rock.y) <= hitRadius) {
        if (rock.rockType === "magnetic" && projectile.type === "deflector") {
          const away = norm(projectile.x - rock.x, projectile.y - rock.y);
          const speed = Math.hypot(projectile.vx, projectile.vy);
          projectile.vx = away.x * speed;
          projectile.vy = away.y * speed;
          addBurst(rock.x, rock.y, "#b060ff", 12);
        } else {
          hitRock(rock, projectile);
          if (!projectile.bounced) {
            projectile.hit = true;
            projectile.life = -1;
          }
        }
        break;
      }
    }
  }

  for (const p of state.particles) {
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.vx *= 0.96;
    p.vy *= 0.96;
    p.life -= dt;
  }
  for (const shock of state.starnetEffects) shock.life -= dt;
  for (const laser of state.lasers) laser.life -= dt;
  for (const ft of state.floatingTexts) { ft.y += ft.vy * dt; ft.life -= dt; }
  state.floatingTexts = state.floatingTexts.filter(ft => ft.life > 0);

  for (const p of state.projectiles) {
    if (p.life <= 0 && !p.hit && !state.tutorialMode) state.missedShots += 1;
  }
  state.projectiles = state.projectiles.filter((p) => p.life > 0 && p.x > -80 && p.x < state.w + 80 && p.y > -80 && p.y < state.h + 80);
  state.rocks = state.rocks.filter((r) => !r.cleared && r.x > -state.w && r.x < state.w * 2 && r.y > -state.h && r.y < state.h * 2);
  state.particles = state.particles.filter((p) => p.life > 0);
  state.starnetEffects = state.starnetEffects.filter((shock) => shock.life > 0);
  state.lasers = state.lasers.filter((laser) => laser.life > 0);

  if (state.bossActive && !state.rocks.some(r => !r.cleared && r.rockType === "boss")) {
    state.bossActive = false;
    state.levelClock = 5;
  }

  if (state.endlessSiege) state.endlessSiegeTime += dt;
  if (state.levelClock <= 0 && !state.bossActive && !state.tutorialMode && !state.levelTransitioning) nextLevel();
  if (state.levelTransitioning && !state.tutorialMode) {
    state.levelTransitionClock -= dt;
    if (state.levelTransitionClock <= 0) finishLevelTransition();
  }
  if (state.tutorialMode) tutorialTick(dt);
  if (state.damage >= 100) endGame("Earth took too many hits.");
}

function togglePause() {
  if (!state.running) return;
  state.paused = !state.paused;
  els.pauseBtn.innerHTML = state.paused ? "▶︎" : "⏸︎";
  els.pauseBtn.title = state.paused ? "Resume" : "Pause";
  els.pauseBtn.classList.toggle("is-paused", state.paused);
}

function frame(now) {
  const dt = Math.min(0.033, (now - state.lastTime) / 1000 || 0);
  state.lastTime = now;
  if (!state.paused) update(dt);
  draw();
  updateHud();
  requestAnimationFrame(frame);
}

function toggleFullscreen() {
  const el = document.documentElement;
  const isFs = document.fullscreenElement || document.webkitFullscreenElement;
  if (!isFs) {
    (el.requestFullscreen || el.webkitRequestFullscreen)?.call(el).catch(() => {});
  } else {
    (document.exitFullscreen || document.webkitExitFullscreen)?.call(document).catch(() => {});
  }
}

const FS_EXPAND = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/></svg>`;
const FS_COMPRESS = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3v3a2 2 0 0 1-2 2H3"/><path d="M21 8h-3a2 2 0 0 1-2-2V3"/><path d="M3 16h3a2 2 0 0 1 2 2v3"/><path d="M16 21v-3a2 2 0 0 1 2-2h3"/></svg>`;

function updateFullscreenIcons() {
  const isFs = document.fullscreenElement || document.webkitFullscreenElement;
  const icon = isFs ? FS_COMPRESS : FS_EXPAND;
  if (els.fullscreenHudBtn) els.fullscreenHudBtn.innerHTML = icon;
  document.querySelectorAll(".panel-fs-btn").forEach(btn => { btn.innerHTML = icon; });
}

window.addEventListener("resize", resize);
if (window.visualViewport) window.visualViewport.addEventListener("resize", resize);

// Native "click" fires at the release point, not the press point. Combined
// with touch-action:none (which drops the browser's own movement-cancels-tap
// check), ordinary finger drift during a tap can lift off over a small HUD
// button even though the press started far away on the canvas. Track where
// each pointer actually went down (and whether a second finger was already
// down at that moment) so critical buttons can require a deliberate,
// single-finger press-and-release on the same element.
const activeTouches = new Set();
let lastPointerDownInfo = { target: null, multiTouch: false };
window.addEventListener("pointerdown", (event) => {
  if (event.pointerType === "touch") activeTouches.add(event.pointerId);
  lastPointerDownInfo = { target: event.target, multiTouch: activeTouches.size > 1 };
}, true);
window.addEventListener("pointerup",     (event) => activeTouches.delete(event.pointerId), true);
window.addEventListener("pointercancel", (event) => activeTouches.delete(event.pointerId), true);

function isDeliberateTap(event, target) {
  if (event.detail === 0) return true; // keyboard-activated click (Enter/Space), no pointer to check
  return !lastPointerDownInfo.multiTouch &&
    (target === lastPointerDownInfo.target || target.contains(lastPointerDownInfo.target));
}

// Apply the deliberate-tap check to every button on screen, not just the exit
// flow: capturing the click at the document level, ahead of each button's own
// listener, means one rule covers all of them (including ones added later)
// instead of repeating the guard at each call site.
document.addEventListener("click", (event) => {
  const btn = event.target.closest("button");
  if (btn && !isDeliberateTap(event, btn)) {
    event.stopImmediatePropagation();
    event.preventDefault();
  }
}, true);

// Stop multi-finger touches from being hijacked into browser gestures
// (pinch-zoom, long-press callout/context menu) mid-game.
shell.addEventListener("contextmenu", (event) => event.preventDefault());
shell.addEventListener("gesturestart",  (event) => event.preventDefault());
shell.addEventListener("gesturechange", (event) => event.preventDefault());
shell.addEventListener("touchstart", (event) => { if (event.touches.length > 1) event.preventDefault(); }, { passive: false });
shell.addEventListener("touchmove",  (event) => { if (event.touches.length > 1) event.preventDefault(); }, { passive: false });

shell.addEventListener("pointerdown", (event) => {
  if (event.target.closest("button") || els.overlay.classList.contains("show") || document.getElementById("endScreen")?.classList.contains("show") || els.confirmExitOverlay.classList.contains("show")) return;
  const dx = event.clientX - state.earth.x;
  const dy = event.clientY - state.earth.y;
  if (Math.hypot(dx, dy) < state.earth.r && state.running && !state.paused) {
    if (!els.starnetBtn.dataset.tutLocked) useStarnet();
    return;
  }
  shoot(event.clientX, event.clientY);
});
let _exitWasPaused = false;
els.exitBtn.addEventListener("click", () => {
  if (!state.running && !isInActiveTutorial()) return;
  _exitWasPaused = state.paused;
  state.paused = true;
  els.confirmExitOverlay.classList.add("show");
});
els.confirmResumeBtn.addEventListener("click", () => {
  els.confirmExitOverlay.classList.remove("show");
  state.paused = _exitWasPaused;
});
els.confirmAbandonBtn.addEventListener("click", () => {
  els.confirmExitOverlay.classList.remove("show");
  state.paused = false;
  missionControl.silence();
  if (isInActiveTutorial()) {
    exitActiveTutorial();
  } else if (state.running) {
    endGame("Mission abandoned.");
  }
});
els.pauseBtn.addEventListener("click", togglePause);
els.starnetBtn.addEventListener("click",   useStarnet);
els.friendlyFireBtn.addEventListener("click", () => {
  state.friendlyFire = !state.friendlyFire;
  els.friendlyFireState.textContent = state.friendlyFire ? "On" : "Off";
  els.friendlyFireBtn.classList.toggle("on",  state.friendlyFire);
  els.friendlyFireBtn.classList.toggle("off", !state.friendlyFire);
  updateHud();
});
els.startBtn.addEventListener("click", resetGame);
els.tutorialBtn.addEventListener("click", () => {
  els.overlay.classList.remove("show");
  els.tutorialSelectOverlay.classList.add("show");
});
els.tutSelBackBtn.addEventListener("click", () => {
  missionControl.silence();
  els.tutorialSelectOverlay.classList.remove("show");
  els.overlay.classList.add("show");
});
els.tutHowToPlayBtn.addEventListener("click", () => {
  els.tutorialSelectOverlay.classList.remove("show");
  els.tutorialOverlay.classList.add("show");
});

// Tutorial combat
els.tutCombatBtn.addEventListener("click", () => {
  startCombat();
});

// Tutorial end screen
els.tutEndStartBtn.addEventListener("click", tutEndStartMission);
els.tutEndRocksBtn.addEventListener("click", () => {
  missionControl.silence();
  tutEndGoToRocks();
});
els.tutEndHowToPlayBtn.addEventListener("click", () => {
  missionControl.silence();
  tutEndGoToHowToPlay();
});
els.tutEndBackBtn.addEventListener("click", () => {
  missionControl.silence();
  tutEndBackToTutorials();
});

// Rock types entry screen
els.tutRocksBtn.addEventListener("click", () => {
  els.tutorialSelectOverlay.classList.remove("show");
  els.rockEntryScreen.classList.add("show");
});
els.rockEntryBackBtn.addEventListener("click", () => {
  missionControl.silence();
  els.rockEntryScreen.classList.remove("show");
  els.tutorialSelectOverlay.classList.add("show");
});
document.querySelectorAll(".rock-entry-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    startRockTypes(btn.dataset.rock);
  });
});
els.tutBackBtn.addEventListener("click",   () => { els.tutorialOverlay.classList.remove("show"); els.overlay.classList.add("show"); });
els.tutPlayBtn.addEventListener("click",   () => { els.tutorialOverlay.classList.remove("show"); resetGame(); });
els.prefsBtn.addEventListener("click", () => {
  const d = document.getElementById("callsignDisplay");
  if (d) d.textContent = state.playerName || "—";
  els.overlay.classList.remove("show");
  els.prefsOverlay.classList.add("show");
  refreshGoogleStatus().catch(() => {});
});
els.prefsBackBtn.addEventListener("click",  () => { els.prefsOverlay.classList.remove("show"); els.overlay.classList.add("show"); });
document.querySelectorAll(".sat-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    state.satelliteOffset = parseInt(btn.dataset.offset, 10) * Math.PI / 180;
    document.querySelectorAll(".sat-btn").forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
  });
});
els.fullscreenHudBtn.addEventListener("click", toggleFullscreen);
document.querySelectorAll(".panel-fs-btn").forEach(btn => btn.addEventListener("click", toggleFullscreen));
function cycleAutoMode() {
  const idx = AUTO_ATTACK_MODES.indexOf(state.autoAttackMode);
  state.autoAttackMode = AUTO_ATTACK_MODES[(idx + 1) % AUTO_ATTACK_MODES.length];
  const label = AUTO_ATTACK_LABELS[state.autoAttackMode];
  els.autoModeLabel.textContent = label;
}
els.autoModeBtn.addEventListener("click", cycleAutoMode);
window.addEventListener("keydown", (event) => {
  if (event.target.tagName === "INPUT" || event.target.tagName === "TEXTAREA") return;
  if (event.key === "1" || event.code === "Numpad1") {
    if (!els.deflectorBtn.dataset.tutLocked) { autoAttack("deflector"); }
  }
  if (event.key === "2" || event.code === "Numpad2") {
    if (!els.blasterBtn.dataset.tutLocked) { autoAttack("blaster"); }
  }
  if (event.key === "3" || event.key.toLowerCase() === "s" || event.code === "Numpad3") {
    if (!els.starnetBtn.dataset.tutLocked) useStarnet();
  }
  if (event.key.toLowerCase() === "p" || event.key === "Escape") { event.preventDefault(); togglePause(); }
  if (event.code === "Space") {
    event.preventDefault();
    if (state.running) {
      if (!els.starnetBtn.dataset.tutLocked) useStarnet();
    } else {
      resetGame();
    }
  }
});
document.addEventListener("fullscreenchange", updateFullscreenIcons);
document.addEventListener("webkitfullscreenchange", updateFullscreenIcons);

els.autoModeLabel.textContent = AUTO_ATTACK_LABELS[state.autoAttackMode];
els.friendlyFireState.textContent = state.friendlyFire ? "On" : "Off";
els.friendlyFireBtn.classList.toggle("on",  state.friendlyFire);
els.friendlyFireBtn.classList.toggle("off", !state.friendlyFire);
resize();
updateMoon(0);
draw(); // Render one frame immediately so canvas never shows blank before first rAF
updateFullscreenIcons();
requestAnimationFrame(frame);

// ── Leaderboard helpers ───────────────────────────────────────────────
function escHtml(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function renderLbRows(rows, listEl) {
  if (!listEl) return;
  if (!rows || !rows.length) {
    listEl.innerHTML = '<div class="lb-empty">No scores yet — be the first!</div>';
    return;
  }
  const medals = ["#1", "#2", "#3"];
  listEl.innerHTML = rows.map((row, i) => {
    const mine = isMySub(row.player_name, row.score, row.level);
    const rank = i < 3 ? `<span class="lb-medal lb-medal-${i+1}">${medals[i]}</span>` : `<span>${i + 1}</span>`;
    const acc  = row.accuracy != null ? `${row.accuracy}%` : "—";
    return `<div class="lb-row${mine ? " lb-mine" : ""}">
      <span class="lb-rank">${rank}</span>
      <span class="lb-name">${escHtml(row.player_name)}</span>
      <span class="lb-score">${row.score.toLocaleString()}</span>
      <span class="lb-level">Lv&nbsp;${row.level}</span>
      <span class="lb-acc">${acc}</span>
    </div>`;
  }).join("");
}

async function loadLeaderboard() {
  const listEl   = document.getElementById("leaderboardList");
  const statusEl = document.getElementById("lbStatus");
  if (!listEl) return;

  if (!isEnabled()) {
    listEl.innerHTML = '<div class="lb-empty">Connect Supabase in <code>src/config.js</code> to enable global scores.</div>';
    return;
  }

  if (statusEl) statusEl.textContent = "Loading…";
  const rows = await fetchLeaderboard();
  if (statusEl) statusEl.textContent = "";
  renderLbRows(rows, listEl);
}

const _arenaLoadingEl = document.getElementById("arenaLoading");
async function loadLeaderboardAndShowOverlay() {
  els.overlay.classList.remove("show");
  _arenaLoadingEl?.classList.add("show");
  _sentinelRows = null;
  await loadLeaderboard();
  _arenaLoadingEl?.classList.remove("show");
  // Reset to high scores tab each time overlay opens
  switchLbTab("high");
  els.overlay.classList.add("show");
}

// ── End-screen buttons ────────────────────────────────────────────────
document.getElementById("endRestartBtn")?.addEventListener("click", () => {
  document.getElementById("endScreen")?.classList.remove("show");
  resetGame();
});
document.getElementById("endMenuBtn")?.addEventListener("click", () => {
  document.getElementById("endScreen")?.classList.remove("show");
  loadLeaderboardAndShowOverlay();
});
document.getElementById("endLbBtn")?.addEventListener("click", () => {
  const lbEl   = document.getElementById("endLeaderboard");
  const listEl = document.getElementById("endLbList");
  if (!lbEl) return;
  lbEl.style.display = "";
  if (endLbRows) {
    renderLbRows(endLbRows, listEl);
  } else {
    // Wait on the submit+fetch chain — doFetch will render when ready since lb is now visible.
    // Fallback: if no chain (shouldn't happen), fetch independently.
    if (!_submitChain) {
      listEl.innerHTML = '<div class="lb-loading">Loading…</div>';
      fetchLeaderboard().then(rows => { endLbRows = rows; renderLbRows(rows, listEl); });
    }
    // _submitChain's doFetch will fire renderLbRows once complete because lb is now visible.
  }
});

// ── Eternal guardian overlay ──────────────────────────────────────────
document.getElementById("enterSiegeBtn")?.addEventListener("click", () => {
  document.getElementById("eternalGuardianOverlay")?.classList.remove("show");
  enterEndlessSiege();
});
document.getElementById("retireBtn")?.addEventListener("click", () => {
  document.getElementById("eternalGuardianOverlay")?.classList.remove("show");
  state.paused = false;
  endGame("10 levels cleared. Earth stands. A guardian's duty fulfilled.");
});

// ── Main menu leaderboard tabs ────────────────────────────────────────
let _sentinelRows = null;

function switchLbTab(tab) {
  const hiTab  = document.getElementById("tabHighScores");
  const senTab = document.getElementById("tabSentinels");
  const lbSec  = document.getElementById("mainLbSection");
  const senSec = document.getElementById("sentinelSection");
  if (tab === "high") {
    hiTab?.classList.add("active");
    senTab?.classList.remove("active");
    lbSec?.classList.remove("hidden");
    senSec?.classList.add("hidden");
  } else {
    hiTab?.classList.remove("active");
    senTab?.classList.add("active");
    lbSec?.classList.add("hidden");
    senSec?.classList.remove("hidden");
    if (!_sentinelRows) {
      const listEl = document.getElementById("sentinelList");
      if (listEl) listEl.innerHTML = '<div class="lb-loading">Loading…</div>';
      fetchSentinels().then(rows => {
        _sentinelRows = rows;
        renderSentinelRows(rows, document.getElementById("sentinelList"));
      });
    }
  }
}

function renderSentinelRows(rows, listEl) {
  if (!listEl) return;
  if (!rows || !rows.length) {
    listEl.innerHTML = '<div class="lb-empty">No sentinels yet — be the first to hold the line.</div>';
    return;
  }
  const medals = ["#1", "#2", "#3"];
  listEl.innerHTML = rows.map((row, i) => {
    const rank = i < 3 ? `<span class="lb-medal lb-medal-${i+1}">${medals[i]}</span>` : `<span>${i + 1}</span>`;
    return `<div class="lb-row">
      <span class="lb-rank">${rank}</span>
      <span class="lb-name">${escHtml(row.player_name)}</span>
      <span class="lb-score sentinel-time">${fmtSiegeTime(row.survival_seconds)}</span>
    </div>`;
  }).join("");
}

document.getElementById("tabHighScores")?.addEventListener("click", () => switchLbTab("high"));
document.getElementById("tabSentinels")?.addEventListener("click",  () => switchLbTab("sentinel"));

// ── Name modal ────────────────────────────────────────────────────────
const nameModal      = document.getElementById("nameModal");
const nameInput      = document.getElementById("nameInput");
const nameConfirmBtn = document.getElementById("nameConfirmBtn");
const nameSkipBtn    = document.getElementById("nameSkipBtn");

function applyName(name) {
  state.playerName = name;
  const display = document.getElementById("callsignDisplay");
  if (display) display.textContent = name || "—";
}

async function confirmName() {
  const name = nameInput?.value.trim();
  const nameErrorEl = document.getElementById("nameError");
  if (nameErrorEl) nameErrorEl.style.display = "none";
  if (!name) { nameInput?.classList.add("input-error"); return; }
  nameInput?.classList.remove("input-error");

  if (isGuestName(name)) {
    if (nameErrorEl) nameErrorEl.style.display = "";
    nameInput?.classList.add("input-error");
    return;
  }

  const claimBlock = document.getElementById("claimBlock");
  const claimInfo  = document.getElementById("claimInfo");
  const claimInput = document.getElementById("claimCodeInput");
  const claimCode  = claimInput?.value.trim() || null;

  const failName = (msg) => {
    if (nameConfirmBtn) nameConfirmBtn.disabled = false;
    if (nameErrorEl) { nameErrorEl.textContent = msg; nameErrorEl.style.display = ""; }
    nameInput?.classList.add("input-error");
  };

  if (isEnabled()) {
    if (nameConfirmBtn) nameConfirmBtn.disabled = true;
    const status = await checkNameStatus(name);
    if (nameConfirmBtn) nameConfirmBtn.disabled = false;

    // Taken by an active owner — nothing the player can do.
    if (!status.available && !status.claimable) {
      failName("That callsign is already taken.");
      return;
    }

    // An imported name nobody owns yet. Show what claiming it carries over,
    // and for the three migrated key-holders, demand their claim code first.
    if (!status.available && status.claimable && claimBlock) {
      const carries = status.score
        ? `Claiming ${name} — ${status.score.toLocaleString()}, Level ${status.level}.`
        : `Claiming ${name}.`;
      if (claimInfo) {
        claimInfo.textContent = status.requiresCode
          ? `${carries} This callsign needs a claim code.`
          : carries;
      }
      claimBlock.style.display = "";
      if (status.requiresCode && !claimCode) {
        setTimeout(() => claimInput?.focus(), 60);
        return;   // wait for the code, then confirm again
      }
    }
  }

  // Generate a fresh ECDSA keypair and register it under this callsign.
  // A new keypair is always generated when a name is set or changed so that
  // each callsign is tied to a unique device identity.
  if (isEnabled()) {
    if (nameConfirmBtn) nameConfirmBtn.disabled = true;
    try {
      const pubJwk = await generateIdentity();
      const result = await registerPublicKey(name, pubJwk, claimCode);
      if (!result?.registered) {
        if (result?.reason === "invalid_code")             failName("That claim code isn't right.");
        else if (result?.reason === "claim_code_required") failName("This callsign needs a claim code.");
        else if (result?.reason === "name_taken")          failName("That callsign is already taken.");
        else                                               failName("Couldn't register that callsign.");
        return;
      }
    } catch { /* non-blocking — player can still play offline */ }
    if (nameConfirmBtn) nameConfirmBtn.disabled = false;
  }

  if (claimBlock) claimBlock.style.display = "none";
  if (claimInput) claimInput.value = "";

  storeName(name);
  applyName(name);
  nameModal.classList.remove("show");
  loadLeaderboardAndShowOverlay();
}

nameConfirmBtn?.addEventListener("click", confirmName);
nameSkipBtn?.addEventListener("click", async () => {
  if (nameSkipBtn) nameSkipBtn.disabled = true;
  const name = await generateGuestName();
  if (nameSkipBtn) nameSkipBtn.disabled = false;
  storeName(name);
  applyName(name);
  nameModal.classList.remove("show");
  loadLeaderboardAndShowOverlay();
});
nameInput?.addEventListener("keydown", e => { if (e.key === "Enter") confirmName(); });
nameInput?.addEventListener("input",   () => nameInput.classList.remove("input-error"));

// ── Google account linking ────────────────────────────────────────────
// Linking preserves the anonymous UID, so the player's callsign and score
// survive a device change — the keypair alone cannot do that.
async function refreshGoogleStatus() {
  const el  = document.getElementById("googleStatus");
  const btn = document.getElementById("linkGoogleBtn");
  if (!el || !btn) return;
  const status = await googleStatus();
  if (!status.available) {
    el.textContent = "Offline — sign-in unavailable.";
    btn.disabled = true;
  } else if (status.linked) {
    el.textContent = `Linked to ${status.email}. Your callsign follows you across devices.`;
    btn.disabled = true;
    btn.textContent = "Linked";
  } else {
    el.textContent = "Link a Google account to keep your callsign if you change device.";
    btn.disabled = false;
    btn.textContent = "Link";
  }
}

document.getElementById("linkGoogleBtn")?.addEventListener("click", async () => {
  const el = document.getElementById("googleStatus");
  const btn = document.getElementById("linkGoogleBtn");
  if (btn) btn.disabled = true;
  if (el) el.textContent = "Opening Google sign-in…";
  const result = await linkGoogle();

  if (!result.linked) {
    if (el) {
      el.textContent = result.reason === "cancelled"
        ? "Sign-in cancelled."
        : "Couldn't link that account.";
    }
    if (btn) btn.disabled = false;
    return;
  }

  if (result.switchedAccount) {
    // Signed into a pre-existing identity; rebind this device's keypair so
    // signature-based submission works again.
    const name = getStoredName();
    if (name && !isGuestName(name)) await rotateDeviceKey(name);
    if (el) el.textContent = "Signed in. Your existing callsign has been restored.";
  }
  await refreshGoogleStatus();
});

// ── Startup ───────────────────────────────────────────────────────────
getPlayerIP().then(ip => { state.playerIP = ip; });
authReady().catch(() => {});

const storedName = getStoredName();
if (storedName) {
  applyName(storedName);
  loadLeaderboardAndShowOverlay();
} else {
  nameModal.classList.add("show");
  setTimeout(() => nameInput?.focus(), 80);
}

// ── Change-name button in Preferences ────────────────────────────────
document.getElementById("changeNameBtn")?.addEventListener("click", () => {
  els.prefsOverlay.classList.remove("show");
  if (nameInput) nameInput.value = isGuestName(state.playerName) ? "" : state.playerName;
  nameModal.classList.add("show");
  setTimeout(() => nameInput?.focus(), 80);
});
