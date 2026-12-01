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
      embers: [],
      heatMotes: []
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

  /* ==================== PANTALLA LCD 20x4 INTEGRADA EN SALA ==================== */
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
      if (svgRow) svgRow.textContent = rows[i];
    }

    const svgBack = $('svgLcdBacklight');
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
        refYellow.setAttribute('opacity', solidYellow ? '0.32' : '0');
      }
    }

    if (redCore) redCore.classList.toggle('led-on-red', onRed);
    if (refRed) refRed.setAttribute('opacity', onRed ? '0.40' : '0');

    if (blueCore) blueCore.classList.toggle('led-on-blue', onBlue);
    if (refBlue) refBlue.setAttribute('opacity', onBlue ? '0.28' : '0');

    if (orangeCore) orangeCore.classList.toggle('led-on-orange', onOrange);
    if (refOrange) refOrange.setAttribute('opacity', onOrange ? '0.34' : '0');
  }

  /* ==================== ELEMENTOS DEL ESCENARIO 2D ==================== */
  function renderSceneElements(data, live) {
    const svgRoot = $('serverRoomSvg');
    const damperGroup = $('ventilationDamperGroup');
    const damperStateText = $('svgDamperState');
    const servoArm = $('servoArmLine');

    // 1. Compuerta motorizada según estado confirmado por ESP32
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
      const rad = ((confirmedAngle - 90) * Math.PI) / 180;
      const x2 = 1114 + Math.cos(rad) * 12;
      const y2 = 180 + Math.sin(rad) * 12;
      servoArm.setAttribute('x2', x2.toFixed(1));
      servoArm.setAttribute('y2', y2.toFixed(1));
    }

    // 2. Sensor DHT22 y señal visual de error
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

    // 4. Indicadores térmicos en servidores del Rack
    document.querySelectorAll('.srv-thermal-led').forEach(function (el) {
      el.setAttribute('fill', live && data && data.calor ? '#f59e0b' : '#1e293b');
    });

    // 5. Vigilancia PIR, puerta y persona 2D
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

    if (pirOverlay) pirOverlay.setAttribute('opacity', vigActive ? '1' : '0');
    if (pirCone && pirFloor) {
      const zoneColor = movConfirmedAlert ? '#f97316' : '#38bdf8';
      pirCone.setAttribute('fill', zoneColor);
      pirCone.setAttribute('stroke', zoneColor);
      pirCone.setAttribute('fill-opacity', movConfirmedAlert ? '0.22' : '0.12');
      pirFloor.setAttribute('fill', zoneColor);
      pirFloor.setAttribute('stroke', zoneColor);
      pirFloor.setAttribute('fill-opacity', movConfirmedAlert ? '0.26' : '0.14');
    }
    if (pirLed) {
      pirLed.setAttribute('fill', !live ? '#334155' : movConfirmedAlert ? '#f97316' : vigActive ? '#38bdf8' : '#475569');
    }

    if (doorGroup) doorGroup.classList.toggle('door-open', showPerson);
    if (doorBar) {
      doorBar.setAttribute('fill', movConfirmedAlert ? '#f97316' : showPerson ? '#38bdf8' : '#22c55e');
    }
    if (humanGroup) {
      humanGroup.classList.toggle('human-hidden', !showPerson);
      humanGroup.classList.toggle('human-inside', showPerson);
      humanGroup.classList.toggle('human-walking', showPerson && !sim.reducedMotion);
    }

    // 6. Representación visual del buzzer (sin emitir audio en la web)
    const buzzerWaves = $('buzzerSoundWaves');
    const buzzerFreq = $('svgBuzzerFreq');
    const buzzerModule = $('svgBuzzerModule');
    const buzzerActive = Boolean(live && data && data.tono > 0 && !data.reconocido);

    if (buzzerWaves) buzzerWaves.setAttribute('opacity', buzzerActive ? '1' : '0');
    if (buzzerModule) buzzerModule.classList.toggle('buzzer-sounding', buzzerActive);
    if (buzzerFreq) {
      buzzerFreq.textContent = live && data ? `${data.tono} Hz` : '0 Hz';
      buzzerFreq.setAttribute('fill', buzzerActive ? '#fde047' : '#94a3b8');
    }

    // Interruptor vigilancia y botón ACK integrados en el tablero mural
    const vigKnob = $('svgVigKnob');
    const vigTrack = $('svgVigTrack');
    const vigLabel = $('svgVigStateLabel');
    if (vigKnob) {
      vigKnob.setAttribute('cx', vigActive ? '879' : '858');
      vigKnob.setAttribute('fill', vigActive ? '#ffffff' : '#94a3b8');
    }
    if (vigTrack) vigTrack.setAttribute('fill', vigActive ? '#0369a1' : '#1e293b');
    if (vigLabel) {
      vigLabel.textContent = vigActive ? 'ACTIVA' : 'INACTIVA';
      vigLabel.setAttribute('fill', vigActive ? '#7dd3fc' : '#64748b');
    }

    const ackCap = $('svgAckCap');
    const ackLabel = $('svgAckLabel');
    if (ackCap) ackCap.setAttribute('fill', live && data && data.reconocido ? '#16a34a' : '#0284c7');
    if (ackLabel) ackLabel.textContent = live && data && data.reconocido ? 'RECONOCIDA' : 'SILENCIAR';

    const espTx = $('esp32TxLed');
    if (espTx) espTx.setAttribute('fill', live ? '#38bdf8' : '#334155');

    // 7. Fuego ilustrativo e iluminación de emergencia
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

  /* ==================== MOTOR CANVAS DE EFECTOS AMBIENTALES ==================== */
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
    sim.particles.heatMotes = Array.from({ length: 28 }, function () {
      return {
        x: 515 + Math.random() * 210,
        y: 170 + Math.random() * 380,
        vy: -(24 + Math.random() * 28),
        r: 1.4 + Math.random() * 2.0,
        phase: Math.random() * Math.PI * 2
      };
    });

    sim.particles.droplets = Array.from({ length: 50 }, function () {
      return {
        x: 155 + Math.random() * 970,
        y: 92 + Math.random() * 465,
        vy: 16 + Math.random() * 28,
        r: 1.6 + Math.random() * 2.1
      };
    });

    sim.particles.dust = Array.from({ length: 54 }, function () {
      return {
        x: 165 + Math.random() * 950,
        y: 95 + Math.random() * 475,
        vx: (Math.random() - 0.5) * 18,
        vy: (Math.random() - 0.5) * 11,
        r: 1.2 + Math.random() * 1.8,
        phase: Math.random() * Math.PI * 2
      };
    });

    sim.particles.smoke = Array.from({ length: 38 }, function () {
      return {
        x: 515 + Math.random() * 270,
        y: 105 + Math.random() * 330,
        vx: (Math.random() - 0.38) * 19,
        vy: -(18 + Math.random() * 24),
        r: 24 + Math.random() * 38,
        life: Math.random()
      };
    });

    sim.particles.airflow = Array.from({ length: 40 }, function (_, idx) {
      return {
        progress: (idx / 40 + Math.random() * 0.06) % 1,
        lane: (idx % 4) - 1.5,
        speed: 0.34 + Math.random() * 0.18
      };
    });

    sim.particles.embers = Array.from({ length: 30 }, function () {
      return {
        x: 572 + Math.random() * 96,
        y: 410 + Math.random() * 65,
        vx: (Math.random() - 0.5) * 30,
        vy: -(42 + Math.random() * 52),
        r: 1.4 + Math.random() * 2.0,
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

    const rate = Math.min(1, dt * 1.9);
    const smokeRate = wantGas > sim.levels.gasSmoke ? Math.min(1, dt * 0.48) : Math.min(1, dt * 1.25);

    sim.levels.heat = lerp(sim.levels.heat, wantHeat, rate);
    sim.levels.highHum = lerp(sim.levels.highHum, wantHighHum, rate);
    sim.levels.lowHum = lerp(sim.levels.lowHum, wantLowHum, rate);
    sim.levels.gasSmoke = lerp(sim.levels.gasSmoke, wantGas, smokeRate);
    sim.levels.fire = lerp(sim.levels.fire, wantFire, rate);
    sim.levels.airflow = lerp(sim.levels.airflow, wantAir, rate);

    const thermalOv = $('thermalOverlay');
    const humHighOv = $('humidityHighOverlay');
    const humLowOv = $('humidityLowOverlay');
    const condGroup = $('wallCondensationGroup');
    const gasOv = $('gasEmergencyOverlay');

    if (thermalOv) thermalOv.setAttribute('opacity', (sim.levels.heat * 1.05).toFixed(2));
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

    const scale = Math.min(cw / VIRTUAL_W, ch / VIRTUAL_H);
    const offsetX = (cw - VIRTUAL_W * scale) * 0.5;
    const offsetY = (ch - VIRTUAL_H * scale) * 0.5;

    ctx.save();
    ctx.translate(offsetX, offsetY);
    ctx.scale(scale, scale);

    const timeSec = ts * 0.001;

    // 1. ONDAS DE CALOR Y PARTÍCULAS TÉRMICAS ALREDEDOR DE LOS SERVIDORES
    if (sim.levels.heat > 0.01) {
      const alpha = sim.levels.heat;
      const waveColumns = [516, 548, 580, 612, 644, 676, 708, 732];
      ctx.lineWidth = 2.6;
      ctx.lineCap = 'round';
      for (let i = 0; i < waveColumns.length; i++) {
        const baseX = waveColumns[i];
        const phase = timeSec * 2.2 + i * 0.85;
        const grad = ctx.createLinearGradient(baseX, 550, baseX, 105);
        grad.addColorStop(0, `rgba(251, 146, 60, ${(0.12 * alpha).toFixed(3)})`);
        grad.addColorStop(0.45, `rgba(249, 115, 22, ${(0.65 * alpha).toFixed(3)})`);
        grad.addColorStop(0.8, `rgba(253, 186, 116, ${(0.28 * alpha).toFixed(3)})`);
        grad.addColorStop(1, 'rgba(253, 224, 71, 0)');
        ctx.strokeStyle = grad;

        ctx.beginPath();
        for (let y = 545; y >= 110; y -= 6) {
          const x = baseX + Math.sin(y * 0.026 + phase) * (5 + (545 - y) * 0.018);
          if (y === 545) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }

      // Micro-partículas cálidas ascendentes
      ctx.fillStyle = `rgba(253, 186, 116, ${(0.48 * alpha).toFixed(3)})`;
      for (const m of sim.particles.heatMotes) {
        m.y += m.vy * dt;
        const wx = m.x + Math.sin(timeSec * 2.5 + m.phase) * 6;
        if (m.y < 115) {
          m.y = 535 + Math.random() * 20;
          m.x = 515 + Math.random() * 210;
        }
        ctx.beginPath();
        ctx.arc(wx, m.y, m.r, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 2. CONDENSACIÓN Y GOTAS DE HUMEDAD ELEVADA
    if (sim.levels.highHum > 0.01) {
      const alpha = sim.levels.highHum;
      ctx.fillStyle = `rgba(186, 230, 253, ${(0.68 * alpha).toFixed(3)})`;
      for (const drop of sim.particles.droplets) {
        drop.y += drop.vy * dt;
        if (drop.y > 558) {
          drop.y = 92 + Math.random() * 35;
          drop.x = 155 + Math.random() * 970;
        }
        ctx.beginPath();
        ctx.ellipse(drop.x, drop.y, drop.r * 0.78, drop.r * 2.1, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 3. PARTÍCULAS SUAVES DE AMBIENTE SECO
    if (sim.levels.lowHum > 0.01) {
      const alpha = sim.levels.lowHum;
      ctx.fillStyle = `rgba(253, 186, 116, ${(0.60 * alpha).toFixed(3)})`;
      for (const mote of sim.particles.dust) {
        mote.x += (mote.vx + Math.sin(timeSec + mote.phase) * 9) * dt;
        mote.y += (mote.vy + Math.cos(timeSec * 0.85 + mote.phase) * 6) * dt;
        if (mote.x < 155) mote.x = 1120;
        if (mote.x > 1120) mote.x = 155;
        if (mote.y < 92) mote.y = 560;
        if (mote.y > 560) mote.y = 92;
        ctx.beginPath();
        ctx.arc(mote.x, mote.y, mote.r * 1.3, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 4. NUBES DE HUMO Y GASES
    const smokeIntensity = Math.max(sim.levels.gasSmoke, sim.levels.fire * 0.88);
    if (smokeIntensity > 0.01) {
      for (const puff of sim.particles.smoke) {
        puff.life += dt * 0.22;
        puff.x += puff.vx * dt + Math.sin(timeSec * 1.2 + puff.r) * dt * 17;
        puff.y += puff.vy * dt;

        if (puff.y < 58 || puff.life > 1) {
          puff.life = 0;
          puff.x = 530 + Math.random() * 220;
          puff.y = sim.levels.fire > 0.2 ? 430 + Math.random() * 35 : 225 + Math.random() * 145;
        }

        const radius = puff.r * (0.78 + puff.life * 0.9);
        const fade = Math.sin(Math.min(1, puff.life) * Math.PI);
        const opacity = 0.50 * smokeIntensity * fade;
        const smokeGrad = ctx.createRadialGradient(puff.x, puff.y, 2, puff.x, puff.y, radius);
        smokeGrad.addColorStop(0, `rgba(148, 163, 184, ${opacity.toFixed(3)})`);
        smokeGrad.addColorStop(0.55, `rgba(71, 85, 105, ${(opacity * 0.75).toFixed(3)})`);
        smokeGrad.addColorStop(1, 'rgba(15, 23, 42, 0)');

        ctx.fillStyle = smokeGrad;
        ctx.beginPath();
        ctx.arc(puff.x, puff.y, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 5. CHISPAS DEL ESCENARIO ILUSTRATIVO DE FUEGO
    if (sim.levels.fire > 0.01) {
      const alpha = sim.levels.fire;
      for (const ember of sim.particles.embers) {
        ember.life += dt * 0.78;
        ember.x += (ember.vx + Math.sin(timeSec * 5 + ember.y * 0.05) * 18) * dt;
        ember.y += ember.vy * dt;
        if (ember.life >= 1 || ember.y < 220) {
          ember.life = 0;
          ember.x = 572 + Math.random() * 96;
          ember.y = 455 + Math.random() * 22;
        }
        const op = (1 - ember.life) * 0.92 * alpha;
        ctx.fillStyle = ember.life < 0.42 ? `rgba(254, 240, 138, ${op.toFixed(3)})` : `rgba(249, 115, 22, ${op.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(ember.x, ember.y, ember.r, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 6. CIRCULACIÓN Y CORRIENTES DE AIRE HACIA LA COMPUERTA ABIERTA
    if (sim.levels.airflow > 0.01) {
      const alpha = sim.levels.airflow;

      // Líneas guía suaves de corriente de aire hacia las lamas abiertas
      ctx.lineWidth = 1.4;
      for (let lane = -1.5; lane <= 1.5; lane += 1) {
        ctx.strokeStyle = `rgba(56, 189, 248, ${(0.16 * alpha).toFixed(3)})`;
        ctx.beginPath();
        for (let step = 0; step <= 20; step++) {
          const t = step / 20;
          const x = 620 + t * 475;
          const y = 365 - Math.sin(t * Math.PI * 0.58) * 175 + lane * 20;
          if (step === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }

      // Estelas dinámicas de flujo de aire
      for (const p of sim.particles.airflow) {
        p.progress += p.speed * dt;
        if (p.progress > 1) p.progress -= 1;

        const t = p.progress;
        const x = 620 + t * 475;
        const y = 365 - Math.sin(t * Math.PI * 0.58) * 175 + p.lane * 20;
        const prevT = Math.max(0, t - 0.068);
        const px = 620 + prevT * 475;
        const py = 365 - Math.sin(prevT * Math.PI * 0.58) * 175 + p.lane * 20;

        const segAlpha = Math.sin(t * Math.PI) * 0.85 * alpha;
        ctx.strokeStyle = `rgba(125, 211, 252, ${segAlpha.toFixed(3)})`;
        ctx.lineWidth = 2.4;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(x, y);
        ctx.stroke();

        ctx.fillStyle = `rgba(224, 242, 254, ${Math.min(1, segAlpha * 1.15).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(x, y, 2.3, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();
    sim.rafId = requestAnimationFrame(drawEnvironmentalCanvas);
  }

  /* ==================== API PÚBLICA ==================== */
  function applyState(data, live, isStale) {
    sim.live = Boolean(live);
    sim.confirmedData = live ? data : null;

    renderLcd(sim.confirmedData, sim.live, isStale);
    renderLeds(sim.confirmedData, sim.live);
    renderSceneElements(sim.confirmedData, sim.live);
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
    isReducedMotion: function () { return sim.reducedMotion; },
    isFireVisual: function () { return sim.fireScenarioVisual; }
  };
})();
