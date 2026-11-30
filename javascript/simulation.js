(function () {
  'use strict';

  window.RackSentinel = window.RackSentinel || {};

  const VIRTUAL_W = 1280;
  const VIRTUAL_H = 720;

  const sim = {
    canvas: null,
    ctx: null,
    live: false,
    reducedMotion: false,
    fireScenarioVisual: false,
    localPersonEntering: false,
    confirmedData: null,

    // Intensidades suavizadas (0..1) para transiciones ambientales fluidas
    levels: {
      heat: 0,
      highHum: 0,
      lowHum: 0,
      gasSmoke: 0,
      fire: 0,
      airflow: 0
    },

    particles: {
      smoke: [],
      droplets: [],
      dust: [],
      airflow: [],
      embers: []
    },

    // Web Audio API para alarma continua opcional
    audio: {
      enabled: false,
      volumePercent: 30,
      ctx: null,
      osc: null,
      filter: null,
      gain: null,
      activeFreq: 0
    },

    rafId: null,
    lastFrameTs: 0
  };

  function $(id) {
    return document.getElementById(id);
  }

  function pad20(text) {
    return String(text).padEnd(20, ' ').slice(0, 20);
  }

  function lerp(current, target, factor) {
    const next = current + (target - current) * factor;
    return Math.abs(target - next) < 0.002 ? target : next;
  }

  /* ==================== PANTALLA LCD 20x4 ==================== */
  function renderLcd(data, live, isStale) {
    let rows;
    let criticalRed = false;

    if (!live || !data) {
      rows = [
        pad20('RACKSENTINEL  20x4'),
        pad20(isStale ? 'DATOS DESACTUALIZ.  ' : 'ESPERANDO A WOKWI...'),
        pad20('T: --.-C  H: --.-%'),
        pad20(isStale ? 'EST: SIN TELEMETRIA ' : 'EST: CONECTANDO...')
      ];
    } else {
      const tempStr =
        data.fallo || data.temperatura === null
          ? '--.-C'
          : (data.temperatura >= 0 ? ' ' : '') + data.temperatura.toFixed(1) + 'C';
      const humStr =
        data.fallo || data.humedad === null
          ? '--.-%'
          : data.humedad.toFixed(1) + '%';

      const row0 = pad20(`T:${tempStr.padStart(6, ' ')} H:${humStr.padStart(6, ' ')}`);
      const vigLabel = data.vigilancia ? 'VIG:ON ' : 'VIG:OFF';
      const row1 = pad20(`GAS:${String(data.gas).padStart(4, ' ')}  ${vigLabel}`);

      const cmpText = data.compuerta || data.angulo >= 45 ? 'CMP:90G' : 'CMP:0G ';
      const flags =
        (data.calor ? 'C' : '-') +
        (data.humedadAnormal ? 'H' : '-') +
        (data.gases ? 'G' : '-') +
        (data.movimiento ? 'M' : '-') +
        (data.fallo ? 'F' : '-');
      const ackFlag = data.reconocido ? ' ACK' : '';
      const row2 = pad20(`${cmpText} [${flags}]${ackFlag}`);

      const prefix = data.alerta === 'NORMAL' ? 'EST: ' : '! ';
      const row3 = pad20(prefix + data.alerta);
      rows = [row0, row1, row2, row3];
      criticalRed = data.alerta === 'ALERTA GASES';
    }

    for (let i = 0; i < 4; i++) {
      const svgRow = $('svgLcdRow' + i);
      const zoomRow = $('lcdZoomRow' + i);
      if (svgRow) svgRow.textContent = rows[i];
      if (zoomRow) zoomRow.textContent = rows[i];
    }

    const bezel = $('lcdScreenBezel');
    const svgBack = $('svgLcdBacklight');
    if (bezel) bezel.classList.toggle('lcd-alert-red', criticalRed);
    if (svgBack) svgBack.setAttribute('fill', criticalRed ? '#331317' : '#132a1d');
  }

  /* ==================== BANCO DE 5 INDICADORES LED ==================== */
  function renderLeds(data, live) {
    const greenCore = $('ledGreenCore');
    const yellowCore = $('ledYellowCore');
    const redCore = $('ledRedCore');
    const blueCore = $('ledBlueCore');
    const orangeCore = $('ledOrangeCore');

    const refGreen = $('reflectGreen');
    const refYellow = $('reflectYellow');
    const refRed = $('reflectRed');
    const refBlue = $('reflectBlue');
    const refOrange = $('reflectOrange');

    const onGreen = Boolean(live && data && data.alerta === 'NORMAL');
    const solidYellow = Boolean(live && data && (data.calor || data.humedadAnormal));
    const blinkYellow = Boolean(live && data && data.fallo && !solidYellow);
    const onRed = Boolean(live && data && data.gases);
    const onBlue = Boolean(live && data && data.vigilancia);
    const onOrange = Boolean(live && data && data.vigilancia && data.movimiento);

    if (greenCore) greenCore.classList.toggle('led-on-green', onGreen);
    if (refGreen) refGreen.setAttribute('opacity', onGreen ? '0.28' : '0');

    if (yellowCore) {
      yellowCore.classList.toggle('led-on-yellow', solidYellow);
      yellowCore.classList.toggle('led-blink-yellow', blinkYellow);
    }
    if (refYellow) {
      refYellow.classList.toggle('reflect-blink-yellow', blinkYellow);
      if (!blinkYellow) {
        refYellow.setAttribute('opacity', solidYellow ? '0.30' : '0');
      }
    }

    if (redCore) redCore.classList.toggle('led-on-red', onRed);
    if (refRed) refRed.setAttribute('opacity', onRed ? '0.38' : '0');

    if (blueCore) blueCore.classList.toggle('led-on-blue', onBlue);
    if (refBlue) refBlue.setAttribute('opacity', onBlue ? '0.28' : '0');

    if (orangeCore) orangeCore.classList.toggle('led-on-orange', onOrange);
    if (refOrange) refOrange.setAttribute('opacity', onOrange ? '0.32' : '0');
  }

  /* ==================== ELEMENTOS SVG DEL ESCENARIO ==================== */
  function renderSceneElements(data, live) {
    const svgRoot = $('serverRoomSvg');
    const damperGroup = $('ventilationDamperGroup');
    const damperStateText = $('svgDamperState');
    const servoArm = $('servoArmLine');

    // 1. Compuerta motorizada (exclusivamente por estado confirmado del ESP32)
    const isDamperOpen = Boolean(live && data && (data.compuerta || data.angulo >= 45));
    const confirmedAngle = live && data ? data.angulo : 0;
    if (damperGroup) {
      damperGroup.classList.toggle('damper-open', isDamperOpen);
    }
    if (damperStateText) {
      damperStateText.textContent = !live || !data
        ? 'SIN ENLACE'
        : (isDamperOpen ? `ABIERTA · ${confirmedAngle}°` : `CERRADA · ${confirmedAngle}°`);
      damperStateText.setAttribute('fill', isDamperOpen ? '#38bdf8' : '#94a3b8');
    }
    if (servoArm) {
      // Gira la biela del servo según el ángulo confirmado (0° vertical -> 90° horizontal)
      const rad = ((confirmedAngle - 90) * Math.PI) / 180;
      const x2 = 1114 + Math.cos(rad) * 12;
      const y2 = 180 + Math.sin(rad) * 12;
      servoArm.setAttribute('x2', x2.toFixed(1));
      servoArm.setAttribute('y2', y2.toFixed(1));
    }

    // 2. Sensor DHT22 y estado de fallo
    const dhtReadout = $('svgDhtReadout');
    const dhtFaultBadge = $('dhtFaultBadge');
    const dhtFrameBox = $('dht22FrameBox');
    if (dhtReadout) {
      if (!live || !data) {
        dhtReadout.textContent = '— °C · — %';
        dhtReadout.setAttribute('fill', '#94a3b8');
      } else if (data.fallo || data.temperatura === null || data.humedad === null) {
        dhtReadout.textContent = '--.- °C · --.- %';
        dhtReadout.setAttribute('fill', '#fda4af');
      } else {
        dhtReadout.textContent = `${data.temperatura.toFixed(1)}°C · ${data.humedad.toFixed(0)}%`;
        dhtReadout.setAttribute('fill', data.calor || data.humedadAnormal ? '#fde047' : '#e2e8f0');
      }
    }
    const showDhtFault = Boolean(live && data && data.fallo);
    if (dhtFaultBadge) dhtFaultBadge.setAttribute('opacity', showDhtFault ? '1' : '0');
    if (dhtFrameBox) dhtFrameBox.setAttribute('stroke', showDhtFault ? '#f43f5e' : '#334863');

    // 3. Sensor MQ-2
    const mq2Readout = $('svgMq2Readout');
    const mq2Dot = $('mq2StatusDot');
    if (mq2Readout) {
      mq2Readout.textContent = live && data ? `${data.gas} ADC` : '—';
      mq2Readout.setAttribute('fill', live && data && data.gases ? '#fca5a5' : '#e2e8f0');
    }
    if (mq2Dot) {
      mq2Dot.setAttribute('fill', !live ? '#475569' : data && data.gases ? '#ef4444' : '#22c55e');
    }

    // 4. Servidores en el Rack (LEDs térmicos en los frontales cuando calor = true)
    const thermalLeds = document.querySelectorAll('.srv-thermal-led');
    thermalLeds.forEach(function (el) {
      el.setAttribute('fill', live && data && data.calor ? '#f59e0b' : '#1e293b');
    });

    // 5. Vigilancia PIR, Puerta de Acceso y Figura Humana 2D
    const pirOverlay = $('pirDetectionOverlay');
    const pirCone = $('pirBeamCone');
    const pirFloor = $('pirFloorZone');
    const pirLed = $('pirUnitLed');
    const doorGroup = $('accessDoorGroup');
    const doorBar = $('doorStatusBar');
    const humanGroup = $('humanFigureGroup');

    const vigActive = Boolean(live && data && data.vigilancia);
    const movConfirmedAlert = Boolean(live && data && data.vigilancia && data.movimiento);
    const showPerson = Boolean(live && (sim.localPersonEntering || (data && data.movimiento)));

    if (pirOverlay) {
      pirOverlay.setAttribute('opacity', vigActive ? '1' : '0');
    }
    if (pirCone && pirFloor) {
      const zoneColor = movConfirmedAlert ? '#f97316' : '#38bdf8';
      pirCone.setAttribute('fill', zoneColor);
      pirCone.setAttribute('stroke', zoneColor);
      pirCone.setAttribute('fill-opacity', movConfirmedAlert ? '0.20' : '0.11');
      pirFloor.setAttribute('fill', zoneColor);
      pirFloor.setAttribute('stroke', zoneColor);
      pirFloor.setAttribute('fill-opacity', movConfirmedAlert ? '0.24' : '0.12');
    }
    if (pirLed) {
      pirLed.setAttribute('fill', !live ? '#334155' : movConfirmedAlert ? '#f97316' : vigActive ? '#38bdf8' : '#475569');
    }

    if (doorGroup) {
      doorGroup.classList.toggle('door-open', showPerson);
    }
    if (doorBar) {
      doorBar.setAttribute('fill', movConfirmedAlert ? '#f97316' : showPerson ? '#38bdf8' : '#22c55e');
    }
    if (humanGroup) {
      humanGroup.classList.toggle('human-hidden', !showPerson);
      humanGroup.classList.toggle('human-inside', showPerson);
      humanGroup.classList.toggle('human-walking', showPerson && !sim.reducedMotion);
    }

    // 6. Alarma Sonora Buzzer en escena + Controles físicos del tablero mural
    const buzzerWaves = $('buzzerSoundWaves');
    const buzzerFreq = $('svgBuzzerFreq');
    const buzzerModule = $('svgBuzzerModule');
    const sounding = Boolean(live && data && data.tono > 0 && !data.reconocido);

    if (buzzerWaves) buzzerWaves.setAttribute('opacity', sounding ? '1' : '0');
    if (buzzerModule) buzzerModule.classList.toggle('buzzer-sounding', sounding);
    if (buzzerFreq) {
      buzzerFreq.textContent = live && data ? `${data.tono} Hz` : '0 Hz';
      buzzerFreq.setAttribute('fill', sounding ? '#fde047' : '#94a3b8');
    }

    // Interruptor vigilancia y botón ACK en tablero mural
    const vigKnob = $('svgVigKnob');
    const vigTrack = $('svgVigTrack');
    const vigLabel = $('svgVigStateLabel');
    if (vigKnob) vigKnob.setAttribute('cx', vigActive ? '879' : '858');
    if (vigKnob) vigKnob.setAttribute('fill', vigActive ? '#ffffff' : '#94a3b8');
    if (vigTrack) vigTrack.setAttribute('fill', vigActive ? '#0369a1' : '#1e293b');
    if (vigLabel) {
      vigLabel.textContent = vigActive ? 'ACTIVA' : 'INACTIVA';
      vigLabel.setAttribute('fill', vigActive ? '#7dd3fc' : '#64748b');
    }

    const ackCap = $('svgAckCap');
    const ackLabel = $('svgAckLabel');
    if (ackCap) ackCap.setAttribute('fill', live && data && data.reconocido ? '#16a34a' : '#0284c7');
    if (ackLabel) {
      ackLabel.textContent = live && data && data.reconocido ? 'RECONOCIDA' : 'SILENCIAR';
    }

    // LED de telemetría en la placa ESP32
    const espTx = $('esp32TxLed');
    if (espTx) {
      espTx.setAttribute('fill', live ? '#38bdf8' : '#334155');
    }

    // 7. Iluminación ambiental general y escenario ilustrativo de incendio
    const showFire = Boolean(live && sim.fireScenarioVisual);
    const fireGroup = $('fireSceneGroup');
    const fireFloor = $('fireFloorGlow');
    const fireBadge = $('fireDidacticBadge');
    if (svgRoot) {
      svgRoot.classList.toggle('fire-active', showFire);
      svgRoot.classList.toggle('gas-emergency-active', Boolean(live && data && data.gases));
    }
    if (fireGroup) fireGroup.setAttribute('opacity', showFire ? '1' : '0');
    if (fireFloor) fireFloor.setAttribute('opacity', showFire ? '1' : '0');
    if (fireBadge) fireBadge.hidden = !showFire;

    // Luminarias del techo cambian sutilmente según condición ambiental
    const lampL = $('lampStripLeft');
    const lampR = $('lampStripRight');
    let lampColor = '#e0f2fe';
    if (live && data) {
      if (data.gases) lampColor = '#fecaca';
      else if (data.calor) lampColor = '#fed7aa';
      else if (data.humedadAnormal && data.humedad !== null && data.humedad >= 50) lampColor = '#7dd3fc';
    }
    if (lampL) lampL.setAttribute('fill', lampColor);
    if (lampR) lampR.setAttribute('fill', lampColor);
  }

  /* ==================== SISTEMA WEB AUDIO API CONTINUO ==================== */
  function ensureAudioContext() {
    if (sim.audio.ctx) return sim.audio.ctx;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;

    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.value = 440;

    filter.type = 'lowpass';
    filter.frequency.value = 1650;

    gain.gain.value = 0;

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    osc.start();

    sim.audio.ctx = ctx;
    sim.audio.osc = osc;
    sim.audio.filter = filter;
    sim.audio.gain = gain;
    return ctx;
  }

  function syncAudioAlarm() {
    if (!sim.audio.ctx || !sim.audio.gain || !sim.audio.osc) return;

    const data = sim.confirmedData;
    const shouldSound =
      sim.audio.enabled &&
      sim.live &&
      data &&
      typeof data.tono === 'number' &&
      data.tono > 0 &&
      !data.reconocido;

    const now = sim.audio.ctx.currentTime;

    if (!shouldSound) {
      sim.audio.gain.gain.setTargetAtTime(0, now, 0.04);
      sim.audio.activeFreq = 0;
      return;
    }

    if (sim.audio.ctx.state === 'suspended') {
      sim.audio.ctx.resume().catch(function () {});
    }

    // Ganancia muy reducida y confortable (máximo 0.065 al 100% del control)
    const targetGain = (sim.audio.volumePercent / 100) * 0.065;
    sim.audio.osc.frequency.setTargetAtTime(data.tono, now, 0.025);
    sim.audio.gain.gain.setTargetAtTime(targetGain, now, 0.05);
    sim.audio.activeFreq = data.tono;
  }

  function setAudioEnabled(enabled) {
    sim.audio.enabled = Boolean(enabled);
    if (sim.audio.enabled) {
      const ctx = ensureAudioContext();
      if (ctx && ctx.state === 'suspended') {
        ctx.resume().catch(function () {});
      }
    }
    syncAudioAlarm();
    return sim.audio.enabled;
  }

  function setAudioVolume(percent) {
    sim.audio.volumePercent = Math.min(100, Math.max(0, Number(percent) || 0));
    syncAudioAlarm();
  }

  /* ==================== MOTOR CANVAS DE PARTÍCULAS Y ONDAS ==================== */
  function resizeCanvas() {
    if (!sim.canvas) return;
    const rect = sim.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));
    if (sim.canvas.width !== w || sim.canvas.height !== h) {
      sim.canvas.width = w;
      sim.canvas.height = h;
    }
  }

  function seedParticles() {
    // Gotas de condensación (humedad elevada)
    sim.particles.droplets = Array.from({ length: 42 }, function () {
      return {
        x: 160 + Math.random() * 960,
        y: 95 + Math.random() * 460,
        vy: 14 + Math.random() * 24,
        r: 1.5 + Math.random() * 1.9,
        alpha: 0.35 + Math.random() * 0.45
      };
    });

    // Partículas suaves de polvo en suspensión (humedad reducida / ambiente seco)
    sim.particles.dust = Array.from({ length: 46 }, function () {
      return {
        x: 170 + Math.random() * 940,
        y: 100 + Math.random() * 480,
        vx: (Math.random() - 0.5) * 16,
        vy: (Math.random() - 0.5) * 10,
        r: 1.1 + Math.random() * 1.6,
        phase: Math.random() * Math.PI * 2
      };
    });

    // Nubes ilustrativas de gases / humo (gases = true)
    sim.particles.smoke = Array.from({ length: 34 }, function () {
      return {
        x: 520 + Math.random() * 260,
        y: 110 + Math.random() * 320,
        vx: (Math.random() - 0.38) * 18,
        vy: -(16 + Math.random() * 22),
        r: 22 + Math.random() * 34,
        life: Math.random()
      };
    });

    // Flujo de aire ilustrativo hacia la compuerta abierta
    sim.particles.airflow = Array.from({ length: 32 }, function (_, idx) {
      return {
        progress: (idx / 32 + Math.random() * 0.08) % 1,
        lane: (idx % 4) - 1.5,
        speed: 0.28 + Math.random() * 0.16
      };
    });

    // Chispas ascendentes para escenario visual de incendio
    sim.particles.embers = Array.from({ length: 26 }, function () {
      return {
        x: 575 + Math.random() * 90,
        y: 410 + Math.random() * 65,
        vx: (Math.random() - 0.5) * 28,
        vy: -(38 + Math.random() * 48),
        r: 1.3 + Math.random() * 1.8,
        life: Math.random()
      };
    });
  }

  function updateTargetLevels(dt) {
    const d = sim.confirmedData;
    const active = sim.live && d !== null;

    const wantHeat = active && d.calor ? 1 : 0;
    const wantHighHum = active && d.humedadAnormal && d.humedad !== null && d.humedad >= 50 ? 1 : 0;
    const wantLowHum = active && d.humedadAnormal && d.humedad !== null && d.humedad < 50 ? 1 : 0;
    const wantGas = active && d.gases ? 1 : 0;
    const wantFire = sim.live && sim.fireScenarioVisual ? 1 : 0;
    const wantAir = active && (d.compuerta || d.angulo >= 45) ? 1 : 0;

    const rate = Math.min(1, dt * 1.8);
    // El humo aumenta gradualmente su densidad visual durante varios segundos
    const smokeRate = wantGas > sim.levels.gasSmoke ? Math.min(1, dt * 0.45) : Math.min(1, dt * 1.2);

    sim.levels.heat = lerp(sim.levels.heat, wantHeat, rate);
    sim.levels.highHum = lerp(sim.levels.highHum, wantHighHum, rate);
    sim.levels.lowHum = lerp(sim.levels.lowHum, wantLowHum, rate);
    sim.levels.gasSmoke = lerp(sim.levels.gasSmoke, wantGas, smokeRate);
    sim.levels.fire = lerp(sim.levels.fire, wantFire, rate);
    sim.levels.airflow = lerp(sim.levels.airflow, wantAir, rate);

    // Sincronizar opacidades de capas atmosféricas SVG con las intensidades progresivas
    const thermalOv = $('thermalOverlay');
    const humHighOv = $('humidityHighOverlay');
    const humLowOv = $('humidityLowOverlay');
    const condGroup = $('wallCondensationGroup');
    const gasOv = $('gasEmergencyOverlay');

    if (thermalOv) thermalOv.setAttribute('opacity', sim.levels.heat.toFixed(2));
    if (humHighOv) humHighOv.setAttribute('opacity', sim.levels.highHum.toFixed(2));
    if (condGroup) condGroup.setAttribute('opacity', sim.levels.highHum.toFixed(2));
    if (humLowOv) humLowOv.setAttribute('opacity', sim.levels.lowHum.toFixed(2));
    if (gasOv) gasOv.setAttribute('opacity', sim.levels.gasSmoke.toFixed(2));
  }

  function drawEnvironmentalCanvas(ts) {
    if (!sim.lastFrameTs) sim.lastFrameTs = ts;
    const dt = Math.min(0.05, (ts - sim.lastFrameTs) / 1000);
    sim.lastFrameTs = ts;

    updateTargetLevels(dt);

    if (!sim.ctx || !sim.canvas) {
      sim.rafId = requestAnimationFrame(drawEnvironmentalCanvas);
      return;
    }

    resizeCanvas();
    const ctx = sim.ctx;
    const cw = sim.canvas.width;
    const ch = sim.canvas.height;
    ctx.clearRect(0, 0, cw, ch);

    if (sim.reducedMotion) {
      sim.rafId = requestAnimationFrame(drawEnvironmentalCanvas);
      return;
    }

    // Escalado uniforme idéntico a preserveAspectRatio="xMidYMid meet" del SVG 1280x720
    const scale = Math.min(cw / VIRTUAL_W, ch / VIRTUAL_H);
    const offsetX = (cw - VIRTUAL_W * scale) * 0.5;
    const offsetY = (ch - VIRTUAL_H * scale) * 0.5;

    ctx.save();
    ctx.translate(offsetX, offsetY);
    ctx.scale(scale, scale);

    const timeSec = ts * 0.001;

    // 1. ONDAS DE CALOR ASCENDENTES (calor = true)
    if (sim.levels.heat > 0.01) {
      const alpha = sim.levels.heat;
      const waveColumns = [522, 558, 594, 630, 666, 702, 730];
      ctx.lineWidth = 2.2;
      ctx.lineCap = 'round';
      for (let i = 0; i < waveColumns.length; i++) {
        const baseX = waveColumns[i];
        const phase = timeSec * 3.1 + i * 0.9;
        const grad = ctx.createLinearGradient(baseX, 540, baseX, 115);
        grad.addColorStop(0, `rgba(251, 146, 60, ${(0.08 * alpha).toFixed(3)})`);
        grad.addColorStop(0.45, `rgba(249, 115, 22, ${(0.42 * alpha).toFixed(3)})`);
        grad.addColorStop(1, 'rgba(253, 224, 71, 0)');
        ctx.strokeStyle = grad;

        ctx.beginPath();
        for (let y = 535; y >= 120; y -= 14) {
          const x = baseX + Math.sin(y * 0.032 + phase) * 8.5;
          if (y === 535) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
    }

    // 2. GOTAS DE CONDENSACIÓN Y NIEBLA FRÍA (humedadAnormal elevada)
    if (sim.levels.highHum > 0.01) {
      const alpha = sim.levels.highHum;
      ctx.fillStyle = `rgba(186, 230, 253, ${(0.62 * alpha).toFixed(3)})`;
      for (const drop of sim.particles.droplets) {
        drop.y += drop.vy * dt;
        if (drop.y > 555) {
          drop.y = 95 + Math.random() * 40;
          drop.x = 160 + Math.random() * 960;
        }
        ctx.beginPath();
        ctx.ellipse(drop.x, drop.y, drop.r * 0.78, drop.r * 1.45, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 3. PARTÍCULAS SUAVES DE POLVO SECO (humedadAnormal reducida)
    if (sim.levels.lowHum > 0.01) {
      const alpha = sim.levels.lowHum;
      ctx.fillStyle = `rgba(253, 186, 116, ${(0.55 * alpha).toFixed(3)})`;
      for (const mote of sim.particles.dust) {
        mote.x += (mote.vx + Math.sin(timeSec + mote.phase) * 8) * dt;
        mote.y += (mote.vy + Math.cos(timeSec * 0.8 + mote.phase) * 5) * dt;
        if (mote.x < 155) mote.x = 1115;
        if (mote.x > 1115) mote.x = 155;
        if (mote.y < 95) mote.y = 560;
        if (mote.y > 560) mote.y = 95;
        ctx.beginPath();
        ctx.arc(mote.x, mote.y, mote.r, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 4. NUBES DE HUMO / GASES (gases = true o incendio ilustrativo)
    const smokeIntensity = Math.max(sim.levels.gasSmoke, sim.levels.fire * 0.85);
    if (smokeIntensity > 0.01) {
      for (const puff of sim.particles.smoke) {
        puff.life += dt * 0.22;
        puff.x += puff.vx * dt + Math.sin(timeSec * 1.2 + puff.r) * 0.25;
        puff.y += puff.vy * dt;

        // Acumulación progresiva cerca del techo antes de reciclar
        if (puff.y < 62 || puff.life > 1) {
          puff.life = 0;
          puff.x = 535 + Math.random() * 210;
          puff.y = sim.levels.fire > 0.2 ? 430 + Math.random() * 35 : 230 + Math.random() * 140;
        }

        const radius = puff.r * (0.75 + puff.life * 0.85);
        const fade = Math.sin(Math.min(1, puff.life) * Math.PI);
        const opacity = 0.34 * smokeIntensity * fade;
        const smokeGrad = ctx.createRadialGradient(puff.x, puff.y, 2, puff.x, puff.y, radius);
        smokeGrad.addColorStop(0, `rgba(148, 163, 184, ${opacity.toFixed(3)})`);
        smokeGrad.addColorStop(0.55, `rgba(71, 85, 105, ${(opacity * 0.72).toFixed(3)})`);
        smokeGrad.addColorStop(1, 'rgba(15, 23, 42, 0)');

        ctx.fillStyle = smokeGrad;
        ctx.beginPath();
        ctx.arc(puff.x, puff.y, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 5. PARTÍCULAS Y CHISPAS DEL ESCENARIO ILUSTRATIVO DE INCENDIO
    if (sim.levels.fire > 0.01) {
      const alpha = sim.levels.fire;
      for (const ember of sim.particles.embers) {
        ember.life += dt * 0.75;
        ember.x += (ember.vx + Math.sin(timeSec * 5 + ember.y * 0.05) * 18) * dt;
        ember.y += ember.vy * dt;
        if (ember.life >= 1 || ember.y < 230) {
          ember.life = 0;
          ember.x = 575 + Math.random() * 90;
          ember.y = 455 + Math.random() * 22;
        }
        const op = (1 - ember.life) * 0.9 * alpha;
        ctx.fillStyle = ember.life < 0.4 ? `rgba(254, 240, 138, ${op.toFixed(3)})` : `rgba(249, 115, 22, ${op.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(ember.x, ember.y, ember.r, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 6. FLUJO ILUSTRATIVO DE CIRCULACIÓN DE AIRE POR LA COMPUERTA (compuerta = true / angulo >= 45)
    if (sim.levels.airflow > 0.01) {
      const alpha = sim.levels.airflow;
      for (const p of sim.particles.airflow) {
        p.progress += p.speed * dt;
        if (p.progress > 1) p.progress -= 1;

        const t = p.progress;
        // Trayectoria curva desde el frente/corona del rack hacia las lamas abiertas de la compuerta
        const x = 635 + t * 455;
        const y = 355 - Math.sin(t * Math.PI * 0.58) * 168 + p.lane * 18;

        const segAlpha = Math.sin(t * Math.PI) * 0.72 * alpha;
        ctx.strokeStyle = `rgba(125, 211, 252, ${segAlpha.toFixed(3)})`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(x - 16, y + 5);
        ctx.lineTo(x, y);
        ctx.stroke();

        ctx.fillStyle = `rgba(186, 230, 253, ${(segAlpha * 1.1).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(x, y, 2.1, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();
    sim.rafId = requestAnimationFrame(drawEnvironmentalCanvas);
  }

  /* ==================== API PÚBLICA DEL SIMULADOR ==================== */
  function applyState(data, live, isStale) {
    sim.live = Boolean(live);
    sim.confirmedData = live ? data : null;

    renderLcd(sim.confirmedData, sim.live, isStale);
    renderLeds(sim.confirmedData, sim.live);
    renderSceneElements(sim.confirmedData, sim.live);
    syncAudioAlarm();
  }

  function setFireVisualScenario(active) {
    sim.fireScenarioVisual = Boolean(active);
    renderSceneElements(sim.confirmedData, sim.live);
  }

  function setLocalPersonEntering(entering) {
    sim.localPersonEntering = Boolean(entering);
    renderSceneElements(sim.confirmedData, sim.live);
  }

  function setReducedMotion(reduced) {
    sim.reducedMotion = Boolean(reduced);
    document.body.classList.toggle('reduced-motion', sim.reducedMotion);
    renderSceneElements(sim.confirmedData, sim.live);
  }

  function init() {
    sim.canvas = $('fxCanvas');
    if (sim.canvas) {
      sim.ctx = sim.canvas.getContext('2d');
    }

    seedParticles();

    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setReducedMotion(true);
    } else {
      applyState(null, false, false);
    }

    window.addEventListener('resize', resizeCanvas);
    sim.rafId = requestAnimationFrame(drawEnvironmentalCanvas);
  }

  window.RackSentinel.simulation = {
    init,
    applyState,
    setFireVisualScenario,
    setLocalPersonEntering,
    setReducedMotion,
    setAudioEnabled,
    setAudioVolume,
    isReducedMotion: function () { return sim.reducedMotion; },
    isAudioEnabled: function () { return sim.audio.enabled; },
    isFireVisual: function () { return sim.fireScenarioVisual; }
  };
})();
