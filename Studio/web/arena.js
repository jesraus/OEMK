import * as T from "three";

/**
 * OEMK Character Test Arena (WASD)
 * Fixed, always-consistent obstacles & Damage Bot for testing character movement,
 * jumping, crouching, attack reach, and ground contact.
 * Strictly enabled ONLY for character models (never for houses/gear/accessories/logos).
 */
export function createArena(world, cam, controls) {
  const root = new T.Group();
  root.name = "OEMK_TestArena";
  root.visible = false;
  world.add(root);

  // Materials (consistent stylized game palette)
  const matPad = new T.MeshStandardMaterial({
    color: 0x1b2d36,
    roughness: 0.85,
    metalness: 0.08,
  });
  const matRing = new T.MeshBasicMaterial({
    color: 0x3ad9b5,
    transparent: true,
    opacity: 0.45,
  });
  const matAccent = new T.MeshStandardMaterial({
    color: 0xff7c35,
    roughness: 0.42,
    metalness: 0.12,
  });
  const matWhite = new T.MeshStandardMaterial({
    color: 0xf4f9fa,
    roughness: 0.5,
  });
  const matDark = new T.MeshStandardMaterial({
    color: 0x263844,
    roughness: 0.6,
    metalness: 0.25,
  });
  const matStep1 = new T.MeshStandardMaterial({
    color: 0x199d86,
    roughness: 0.5,
  });
  const matStep2 = new T.MeshStandardMaterial({
    color: 0x14776c,
    roughness: 0.5,
  });
  const matBotBody = new T.MeshStandardMaterial({
    color: 0xe64b3c,
    roughness: 0.42,
    metalness: 0.18,
  });
  const matBotHit = new T.MeshStandardMaterial({
    color: 0xffd046,
    emissive: 0xff6222,
    emissiveIntensity: 0.7,
    roughness: 0.3,
  });
  const matEye = new T.MeshBasicMaterial({ color: 0x7efce0 });

  // 1. Arena Floor + Distance Markers
  const pad = new T.Mesh(new T.CylinderGeometry(8.6, 8.9, 0.08, 48), matPad);
  pad.position.y = -0.045;
  root.add(pad);
  for (const r of [2.2, 4.8, 7.6]) {
    const ring = new T.Mesh(new T.RingGeometry(r - 0.03, r + 0.03, 64), matRing);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.004;
    root.add(ring);
  }

  // 2. Fixed Training Damage Bot ("Hasar Botu") at (0, 0, 2.75)
  const botPos = new T.Vector3(0, 0, 2.75);
  const botGroup = new T.Group();
  botGroup.position.copy(botPos);
  root.add(botGroup);

  const botBase = new T.Mesh(new T.CylinderGeometry(0.42, 0.48, 0.14, 20), matDark);
  botBase.position.y = 0.07;
  botGroup.add(botBase);

  const botPivot = new T.Group();
  botPivot.position.y = 0.14;
  botGroup.add(botPivot);

  const botPost = new T.Mesh(new T.CylinderGeometry(0.08, 0.1, 0.52, 12), matDark);
  botPost.position.y = 0.26;
  botPivot.add(botPost);

  const botTorso = new T.Mesh(new T.CylinderGeometry(0.29, 0.24, 0.74, 18), matBotBody);
  botTorso.position.y = 0.86;
  botPivot.add(botTorso);

  const botTarget = new T.Mesh(new T.TorusGeometry(0.14, 0.028, 10, 24), matWhite);
  botTarget.position.set(0, 0.88, -0.27);
  botPivot.add(botTarget);

  const botArms = new T.Mesh(new T.BoxGeometry(1.06, 0.12, 0.12), matDark);
  botArms.position.y = 1.06;
  botPivot.add(botArms);

  const botHead = new T.Mesh(new T.SphereGeometry(0.21, 18, 14), matWhite);
  botHead.position.y = 1.44;
  botPivot.add(botHead);

  const botVisor = new T.Mesh(new T.BoxGeometry(0.26, 0.08, 0.06), matEye);
  botVisor.position.set(0, 1.45, -0.18);
  botPivot.add(botVisor);

  // Floating HP bar sprite for Hasar Botu
  const hpCanvas = document.createElement("canvas");
  hpCanvas.width = 256;
  hpCanvas.height = 72;
  const hpCtx = hpCanvas.getContext("2d");
  const hpTex = new T.CanvasTexture(hpCanvas);
  const hpSprite = new T.Sprite(
    new T.SpriteMaterial({ map: hpTex, transparent: true, depthTest: false }),
  );
  hpSprite.scale.set(1.12, 0.32, 1);
  hpSprite.position.set(0, 1.98, 0);
  botGroup.add(hpSprite);

  // Floating damage popup sprite
  const dmgCanvas = document.createElement("canvas");
  dmgCanvas.width = 160;
  dmgCanvas.height = 64;
  const dmgCtx = dmgCanvas.getContext("2d");
  const dmgTex = new T.CanvasTexture(dmgCanvas);
  const dmgSprite = new T.Sprite(
    new T.SpriteMaterial({ map: dmgTex, transparent: true, depthTest: false }),
  );
  dmgSprite.scale.set(0.95, 0.38, 1);
  dmgSprite.visible = false;
  botGroup.add(dmgSprite);

  let botHp = 100;
  let botHitFlash = 0;
  let botTilt = 0;
  let botTiltVel = 0;
  let botRespawn = 0;
  let dmgPopTimer = 0;

  function drawBotHp(label = "") {
    hpCtx.clearRect(0, 0, 256, 72);
    hpCtx.fillStyle = "rgba(10, 18, 24, 0.86)";
    hpCtx.beginPath();
    hpCtx.roundRect(6, 6, 244, 60, 14);
    hpCtx.fill();
    hpCtx.strokeStyle = botHp > 0 ? "#4ce5c1" : "#ff8652";
    hpCtx.lineWidth = 2;
    hpCtx.stroke();
    hpCtx.fillStyle = "#eefaf8";
    hpCtx.font = "bold 18px Segoe UI, sans-serif";
    hpCtx.textAlign = "center";
    hpCtx.fillText(label || `Hasar Botu · ${botHp}/100`, 128, 30);
    hpCtx.fillStyle = "#263842";
    hpCtx.beginPath();
    hpCtx.roundRect(22, 41, 212, 14, 7);
    hpCtx.fill();
    if (botHp > 0) {
      hpCtx.fillStyle = botHp > 40 ? "#2ad4a8" : "#ff6b4a";
      hpCtx.beginPath();
      hpCtx.roundRect(22, 41, (212 * botHp) / 100, 14, 7);
      hpCtx.fill();
    }
    hpTex.needsUpdate = true;
  }
  drawBotHp();

  function showDmgPopup(text, color = "#ffd046") {
    dmgCtx.clearRect(0, 0, 160, 64);
    dmgCtx.font = "900 34px Segoe UI, sans-serif";
    dmgCtx.textAlign = "center";
    dmgCtx.strokeStyle = "#111";
    dmgCtx.lineWidth = 6;
    dmgCtx.strokeText(text, 80, 44);
    dmgCtx.fillStyle = color;
    dmgCtx.fillText(text, 80, 44);
    dmgTex.needsUpdate = true;
    dmgSprite.visible = true;
    dmgSprite.position.set(0, 1.75, 0);
    dmgPopTimer = 0.85;
  }

  // 3. Fixed Jump Hurdle ("Zıplama Engeli") at (-2.45, 0, 1.2)
  const hurdleGroup = new T.Group();
  hurdleGroup.position.set(-2.45, 0, 1.2);
  root.add(hurdleGroup);
  for (const sx of [-1.0, 1.0]) {
    const post = new T.Mesh(new T.BoxGeometry(0.12, 0.72, 0.12), matDark);
    post.position.set(sx, 0.36, 0);
    hurdleGroup.add(post);
  }
  for (let i = 0; i < 6; i++) {
    const seg = new T.Mesh(
      new T.BoxGeometry(0.34, 0.14, 0.14),
      i % 2 === 0 ? matAccent : matWhite,
    );
    seg.position.set(-0.85 + i * 0.34, 0.58, 0);
    hurdleGroup.add(seg);
  }

  // 4. Fixed Stepping Platform ("Zıplama Platformu") at (2.45, 0, 1.2)
  const step1 = new T.Mesh(new T.BoxGeometry(1.5, 0.52, 1.5), matStep1);
  step1.position.set(2.3, 0.26, 1.2);
  root.add(step1);
  const step2 = new T.Mesh(new T.BoxGeometry(1.4, 1.04, 1.4), matStep2);
  step2.position.set(3.55, 0.52, 1.2);
  root.add(step2);

  // 5. Fixed Crouch Gate ("Çömelme Engeli") at (-2.45, 0, -2.0) — clear of follow camera!
  const crouchGroup = new T.Group();
  crouchGroup.position.set(-2.45, 0, -2.0);
  root.add(crouchGroup);
  for (const sx of [-1.2, 1.2]) {
    const col = new T.Mesh(new T.BoxGeometry(0.16, 1.85, 0.16), matDark);
    col.position.set(sx, 0.925, 0);
    crouchGroup.add(col);
  }
  const beam = new T.Mesh(new T.BoxGeometry(2.56, 0.28, 0.26), matAccent);
  beam.position.set(0, 1.42, 0);
  crouchGroup.add(beam);

  // Solid obstacle boxes for collision / platform landing
  const platforms = [
    { minX: 1.55, maxX: 3.05, minZ: 0.45, maxZ: 1.95, topY: 0.52 },
    { minX: 2.85, maxX: 4.25, minZ: 0.5, maxZ: 1.9, topY: 1.04 },
    // Jump hurdle bar (can jump over when y > 0.52)
    { minX: -3.55, maxX: -1.35, minZ: 1.02, maxZ: 1.38, topY: 0.65, hurdle: true },
  ];
  const crouchGate = {
    minX: -3.7,
    maxX: -1.2,
    minZ: -2.23,
    maxZ: -1.77,
    clearY: 1.28,
  };

  // State
  let enabled = false;
  let actor = null;
  let playClipFn = null;
  let activeClipName = "";
  let basePos = new T.Vector3();
  const pos = new T.Vector3();
  let yaw = 0;
  let vy = 0;
  let grounded = true;
  let actionLock = 0;
  let playerHp = 100;
  let deathTimer = null;
  let attachedProp = null;
  let attachedBone = null;
  let attachedBaseScale = 1;
  const keys = new Set();
  const tmpFwd = new T.Vector3();
  const tmpRight = new T.Vector3();
  const moveDir = new T.Vector3();

  function requestClip(name, fallback = "Idle") {
    if (!playClipFn) return;
    if (activeClipName === name) return;
    if (playClipFn(name)) {
      activeClipName = name;
    } else if (fallback && activeClipName !== fallback && playClipFn(fallback)) {
      activeClipName = fallback;
    }
  }

  function resetActor() {
    if (deathTimer) {
      clearTimeout(deathTimer);
      deathTimer = null;
    }
    pos.set(0, 0, 0);
    yaw = 0;
    vy = 0;
    grounded = true;
    actionLock = 0;
    playerHp = 100;
    botHp = 100;
    botHitFlash = 0;
    botTorso.material = matBotBody;
    botRespawn = 0;
    botTilt = 0;
    botTiltVel = 0;
    dmgPopTimer = 0;
    dmgSprite.visible = false;
    drawBotHp();
    if (actor) {
      actor.position.set(basePos.x, basePos.y, basePos.z);
      actor.rotation.y = 0;
    }
    requestClip("Idle");
    controls.target.set(0, 1.0, 0.65);
    cam.position.set(2.35, 3.05, -4.75);
    controls.update();
  }

  function triggerAttack() {
    if (!enabled || !actor) return;
    actionLock = 0.62;
    activeClipName = "";
    requestClip("Attack", "Wave");
    const dist = Math.hypot(pos.x - botPos.x, pos.z - botPos.z);
    if (dist <= 2.35 && botHp > 0) {
      botHp = Math.max(0, botHp - 25);
      botHitFlash = 0.22;
      botTiltVel = 5.4;
      showDmgPopup(botHp === 0 ? "KO!" : "-25", botHp === 0 ? "#ff6852" : "#ffd046");
      drawBotHp(botHp === 0 ? "Bot yenileniyor…" : "");
      if (botHp === 0) botRespawn = 1.65;
    } else if (dist > 2.35) {
      showDmgPopup("Yaklaş!", "#7efce0");
    }
  }

  function triggerJump() {
    if (!enabled || !actor || !grounded) return;
    vy = 6.35;
    grounded = false;
    activeClipName = "";
    requestClip("Jump", "Run");
  }

  function triggerTakeHit() {
    if (!enabled || !actor) return;
    playerHp = Math.max(0, playerHp - 35);
    if (playerHp === 0) {
      actionLock = 1.35;
      activeClipName = "";
      requestClip("Death", "Hit");
      showDmgPopup("Yenildi!", "#ff5a5a");
      if (deathTimer) clearTimeout(deathTimer);
      deathTimer = setTimeout(() => {
        deathTimer = null;
        playerHp = 100;
        if (enabled) {
          activeClipName = "";
          requestClip("Idle");
        }
      }, 1450);
    } else {
      actionLock = 0.55;
      activeClipName = "";
      requestClip("Hit", "Idle");
      showDmgPopup("Hasar -35", "#ff8d54");
    }
  }

  function triggerWave() {
    if (!enabled || !actor) return;
    actionLock = 1.2;
    activeClipName = "";
    requestClip("Wave", "Idle");
  }

  const onKeyDown = (e) => {
    if (!enabled) return;
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    const k = e.code;
    if (
      [
        "KeyW",
        "KeyA",
        "KeyS",
        "KeyD",
        "ArrowUp",
        "ArrowDown",
        "ArrowLeft",
        "ArrowRight",
        "Space",
        "KeyC",
        "KeyF",
        "KeyE",
        "KeyT",
        "KeyR",
        "ShiftLeft",
        "ShiftRight",
      ].includes(k)
    ) {
      e.preventDefault();
    }
    keys.add(k);
    if (k === "Space") triggerJump();
    else if (k === "KeyF") triggerAttack();
    else if (k === "KeyE") triggerWave();
    else if (k === "KeyT") triggerTakeHit();
    else if (k === "KeyR") resetActor();
  };
  const onKeyUp = (e) => keys.delete(e.code);
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);

  function detachProp() {
    if (attachedProp && attachedBone) {
      attachedBone.remove(attachedProp);
    }
    attachedProp = null;
    attachedBone = null;
  }

  function findSocketBone(socketName) {
    if (!actor) return null;
    const aliases =
      socketName === "LeftHand"
        ? ["LeftHand", "mixamorig:LeftHand", "LeftForeArm", "mixamorig:LeftForeArm"]
        : socketName === "Chest"
          ? ["Chest", "mixamorig:Spine2", "Spine", "mixamorig:Spine"]
          : ["RightHand", "mixamorig:RightHand", "RightForeArm", "mixamorig:RightForeArm"];
    for (const nm of aliases) {
      const b = actor.getObjectByName(nm);
      if (b) return b;
    }
    return actor;
  }

  function attachPropScene(propScene, socketName = "RightHand", scaleFactor = 1) {
    detachProp();
    if (!actor || !propScene) return false;
    const bone = findSocketBone(socketName);
    if (!bone) return false;
    const holder = new T.Group();
    holder.name = "OEMK_AttachedProp";
    const box = new T.Box3().setFromObject(propScene);
    const sz = box.isEmpty() ? new T.Vector3(1, 1, 1) : box.getSize(new T.Vector3());
    const ctr = box.isEmpty() ? new T.Vector3() : box.getCenter(new T.Vector3());
    const maxDim = Math.max(sz.x, sz.y, sz.z, 0.01);
    const actorScale = Math.max(0.01, actor.scale.x || 1);
    const targetSize = (socketName === "Chest" ? 0.62 : 0.72) / actorScale;
    attachedBaseScale = targetSize / maxDim;
    propScene.position.sub(ctr);
    holder.add(propScene);
    holder.scale.setScalar(attachedBaseScale * scaleFactor);
    if (socketName === "Chest") {
      holder.position.set(0, 0.05 / actorScale, -0.22 / actorScale);
    } else {
      holder.position.set(0, -0.05 / actorScale, 0.08 / actorScale);
    }
    bone.add(holder);
    attachedProp = holder;
    attachedBone = bone;
    return true;
  }

  function setPropScale(scaleFactor) {
    if (attachedProp) {
      attachedProp.scale.setScalar(attachedBaseScale * scaleFactor);
    }
  }

  function setEnabled(on, modelGroup = null, origPos = null, playFn = null) {
    if (!on) {
      detachProp();
      if (deathTimer) {
        clearTimeout(deathTimer);
        deathTimer = null;
      }
      botHitFlash = 0;
      botTorso.material = matBotBody;
      if (enabled && actor) {
        actor.position.copy(basePos);
        actor.rotation.y = 0;
      }
      enabled = false;
      root.visible = false;
      keys.clear();
      return false;
    }
    actor = modelGroup;
    basePos = origPos ? origPos.clone() : actor.position.clone();
    playClipFn = playFn;
    enabled = true;
    root.visible = true;
    activeClipName = "";
    resetActor();
    return true;
  }

  function update(dt) {
    if (!enabled || !actor) return;
    const step = Math.min(dt, 0.05);

    // Bot spring-wobble, hit flash & respawn
    if (botHitFlash > 0) {
      botHitFlash = Math.max(0, botHitFlash - step);
      botTorso.material = botHitFlash > 0 ? matBotHit : matBotBody;
    }
    botTiltVel += (-botTilt * 42 - botTiltVel * 6.5) * step;
    botTilt += botTiltVel * step;
    botPivot.rotation.x = botTilt;
    if (botRespawn > 0) {
      botRespawn -= step;
      if (botRespawn <= 0) {
        botHp = 100;
        drawBotHp();
      }
    }
    if (dmgPopTimer > 0) {
      dmgPopTimer -= step;
      dmgSprite.position.y += step * 0.7;
      if (dmgPopTimer <= 0) dmgSprite.visible = false;
    }

    // Read movement input relative to camera yaw
    const crouchHeld = keys.has("KeyC");
    const sprintHeld = keys.has("ShiftLeft") || keys.has("ShiftRight");
    const fwdIn =
      (keys.has("KeyW") || keys.has("ArrowUp") ? 1 : 0) -
      (keys.has("KeyS") || keys.has("ArrowDown") ? 1 : 0);
    const sideIn =
      (keys.has("KeyD") || keys.has("ArrowRight") ? 1 : 0) -
      (keys.has("KeyA") || keys.has("ArrowLeft") ? 1 : 0);

    cam.getWorldDirection(tmpFwd);
    tmpFwd.y = 0;
    if (tmpFwd.lengthSq() < 1e-6) tmpFwd.set(0, 0, 1);
    tmpFwd.normalize();
    tmpRight.set(-tmpFwd.z, 0, tmpFwd.x);

    moveDir.set(0, 0, 0);
    moveDir.addScaledVector(tmpFwd, fwdIn).addScaledVector(tmpRight, sideIn);
    const moving = moveDir.lengthSq() > 1e-4;
    const speed = crouchHeld ? 1.45 : sprintHeld ? 4.4 : 2.45;

    let nextX = pos.x;
    let nextZ = pos.z;
    if (moving && actionLock <= 0.15) {
      moveDir.normalize();
      nextX += moveDir.x * speed * step;
      nextZ += moveDir.z * speed * step;
      const targetYaw = Math.atan2(moveDir.x, moveDir.z);
      let diff = targetYaw - yaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      yaw += diff * Math.min(1, step * 12);
    }

    // Clamp to arena radius
    const rad = Math.hypot(nextX, nextZ);
    if (rad > 7.9) {
      nextX = (nextX / rad) * 7.9;
      nextZ = (nextZ / rad) * 7.9;
    }

    // Bot cylinder pushback
    const bx = nextX - botPos.x;
    const bz = nextZ - botPos.z;
    const bd = Math.hypot(bx, bz);
    if (bd < 0.72 && bd > 1e-5) {
      nextX = botPos.x + (bx / bd) * 0.72;
      nextZ = botPos.z + (bz / bd) * 0.72;
    }

    // Crouch gate collision when standing upright
    if (
      !crouchHeld &&
      pos.y < 0.2 &&
      nextX > crouchGate.minX &&
      nextX < crouchGate.maxX &&
      nextZ > crouchGate.minZ &&
      nextZ < crouchGate.maxZ
    ) {
      nextZ = pos.z;
    }

    // Platform & jump hurdle collision + landing height
    let floorY = 0;
    const prevY = pos.y;
    for (const pl of platforms) {
      const inside =
        nextX > pl.minX - 0.22 &&
        nextX < pl.maxX + 0.22 &&
        nextZ > pl.minZ - 0.22 &&
        nextZ < pl.maxZ + 0.22;
      if (!inside) continue;
      if (prevY >= pl.topY - 0.12) {
        if (!pl.hurdle) floorY = Math.max(floorY, pl.topY);
      } else {
        // Blocked horizontally unless jumping over hurdle
        nextX = pos.x;
        nextZ = pos.z;
      }
    }

    const dx = nextX - pos.x;
    const dz = nextZ - pos.z;
    pos.x = nextX;
    pos.z = nextZ;

    // Gravity & landing
    vy -= 16.5 * step;
    pos.y += vy * step;
    if (pos.y <= floorY) {
      pos.y = floorY;
      vy = 0;
      grounded = true;
    } else {
      grounded = false;
    }

    // Apply transform to character
    actor.position.set(basePos.x + pos.x, basePos.y + pos.y, basePos.z + pos.z);
    actor.rotation.y = yaw;

    // Smooth camera follow keeping user's orbit offset
    controls.target.x += dx;
    controls.target.z += dz;
    controls.target.y += (pos.y + (crouchHeld ? 0.65 : 0.95) - controls.target.y) * Math.min(1, step * 8);
    cam.position.x += dx;
    cam.position.z += dz;

    // Animation state machine
    if (actionLock > 0) {
      actionLock -= step;
    } else if (!grounded) {
      requestClip(vy > 0.4 ? "Jump" : "Fall", "Run");
    } else if (crouchHeld) {
      requestClip("Crouch", "Idle");
    } else if (moving) {
      requestClip(sprintHeld ? "Run" : "Walk", "Walk");
    } else {
      requestClip("Idle");
    }
  }

  return {
    isEnabled: () => enabled,
    setEnabled,
    update,
    resetActor,
    triggerAttack,
    triggerJump,
    triggerTakeHit,
    triggerWave,
    attachPropScene,
    detachProp,
    setPropScale,
    hasProp: () => Boolean(attachedProp),
  };
}
