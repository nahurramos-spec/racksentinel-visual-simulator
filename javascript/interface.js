(function () {
  'use strict';

  const mqttApi = window.RackSentinel.mqtt;
  const simApi = window.RackSentinel.simulation;

  const MAX_SERIES_POINTS = 120;
  const MAX_LOG_ITEMS = 80;

  const uiState = {
    selectedComponent: null,
    activePreset: null,
    series: {
      temp: [],
      hum: [],
      gas: [],
      gasFiltered: []
    },
    events: []
  };

  function $(id) {
    return document.getElementById(id);
  }

  /* ==================== CATÁLOGO DE COMPONENTES INTERACTIVOS DE LA SALA ==================== */
  const COMPONENT_INFO = {
    rack: {
      category: 'Infraestructura Crítica',
      title: 'Rack Principal de Servidores 42U',
      desc: 'Aloja los servidores virtuales, base de datos institucional, almacenamiento SAN RAID y respaldo UPS. Es el foco térmico principal supervisado por RackSentinel.',
      stateText: function (d, live) {
        if (!live || !d) return 'Sin telemetría activa';
        if (d.gases) return 'Riesgo crítico por gases en entorno';
        if (d.calor) return `Sobrecalentamiento activo (${d.temperatura !== null ? d.temperatura.toFixed(1) + ' °C' : '—'})`;
        return 'Operación térmica nominal';
      }
    },
    gabinete: {
      category: 'Comunicaciones',
      title: 'Gabinete Secundario de Red 19"',
      desc: 'Concentra la bandeja de fibra óptica OM4, patch panel Cat6A, conmutador core gestionable y enrutador de borde del centro de cómputo.',
      stateText: function (d, live) {
        return live && d ? 'Enlaces troncales operativos' : 'En espera de enlace MQTT';
      }
    },
    compuerta: {
      category: 'Actuador Electromecánico',
      title: 'Compuerta Motorizada de Ventilación',
      desc: 'Accionada por servomotor controlado desde el ESP32. Se abre (90°) para disipar calor o anomalías ambientales y se cierra (0°) ante presencia de gases o condiciones normales.',
      stateText: function (d, live) {
        if (!live || !d) return 'Estado desconocido (sin conexión)';
        return (d.compuerta || d.angulo >= 45)
          ? `ABIERTA · Ángulo confirmado ${d.angulo}°`
          : `CERRADA · Ángulo confirmado ${d.angulo}°`;
      }
    },
    rejillas: {
      category: 'Climatización Pasiva',
      title: 'Rejillas de Impulsión y Retorno',
      desc: 'Baldosas perforadas en el piso falso técnico y rejilla mural de retorno que canalizan la circulación de aire cuando la compuerta motorizada se abre.',
      stateText: function (d, live) {
        if (!live || !d) return 'Sin telemetría';
        return (d.compuerta || d.angulo >= 45) ? 'Circulación de aire activa' : 'Flujo en reposo (compuerta cerrada)';
      }
    },
    dht22: {
      category: 'Sensor Ambiental Digital',
      title: 'Sensor DHT22 (Temperatura y Humedad)',
      desc: 'Mide temperatura (-40 a 80 °C) y humedad relativa (0 a 100 %). Si ocurre desconexión o lectura inválida, el ESP32 declara FALLO DHT22 sin sustituir valores por cero.',
      stateText: function (d, live) {
        if (!live || !d) return '— °C · — %';
        if (d.fallo || d.temperatura === null || d.humedad === null) {
          return 'FALLO DE LECTURA (— °C · — %)';
        }
        return `${d.temperatura.toFixed(1)} °C · ${d.humedad.toFixed(1)} %`;
      },
      actionLabel: function (snap) {
        if (!snap.webControlActive || !snap.live) return null;
        return snap.inputs.fallo ? 'Restaurar sensor DHT22' : 'Simular fallo DHT22';
      },
      onAction: function () {
        const chk = $('chkFalloDht');
        if (!chk || chk.disabled) return;
        chk.checked = !chk.checked;
        handleControlMutation();
      }
    },
    mq2: {
      category: 'Sensor Electroquímico',
      title: 'Sensor MQ-2 (Gases y Humo)',
      desc: 'Entrega una lectura analógica digitalizada por el ADC de 12 bits del ESP32 (0–4095) con filtrado exponencial para evitar falsos disparos por ruido.',
      stateText: function (d, live) {
        if (!live || !d) return '— ADC';
        const filt = typeof d.gasFiltrado === 'number' ? d.gasFiltrado.toFixed(1) : '—';
        return `ADC: ${d.gas} · Filtrado: ${filt}${d.gases ? ' (ALERTA)' : ''}`;
      }
    },
    pir: {
      category: 'Seguridad Física',
      title: 'Sensor Infrarrojo Pasivo (PIR)',
      desc: 'Detecta variaciones infrarrojas por desplazamiento humano en el acceso. Solo genera alerta de seguridad cuando el modo de vigilancia se encuentra activado.',
      stateText: function (d, live) {
        if (!live || !d) return 'Sin datos';
        if (!d.vigilancia) return `Vigilancia desactivada (Mov: ${d.movimiento ? 'Sí' : 'No'})`;
        return d.movimiento ? 'MOVIMIENTO CONFIRMADO BAJO VIGILANCIA' : 'Supervisando zona (sin movimiento)';
      }
    },
    puerta: {
      category: 'Acceso Físico',
      title: 'Puerta Cortafuego de Acceso TI',
      desc: 'Punto de ingreso desde el pasillo académico. Permite simular la entrada de personal técnico o visitantes hacia el área cubierta por el sensor PIR.',
      stateText: function (d, live, snap) {
        const open = live && (snap.inputs.movimiento && snap.webControlActive || (d && d.movimiento));
        return open ? 'Puerta abierta · Ingreso en curso' : 'Puerta cerrada';
      },
      actionLabel: function (snap) {
        if (!snap.webControlActive || !snap.live) return null;
        return snap.inputs.movimiento ? 'Finalizar movimiento en sala' : 'Simular ingreso por puerta';
      },
      onAction: function () {
        const chk = $('chkMovimiento');
        if (!chk || chk.disabled) return;
        chk.checked = !chk.checked;
        handleControlMutation();
      }
    },
    persona: {
      category: ' Simulación de Presencia',
      title: 'Persona en Sala de Servidores',
      desc: 'Representa el desplazamiento físico dentro de la sala. El sensor PIR detecta movimiento corporal sin clasificar por sí mismo si la persona está autorizada.',
      stateText: function (d, live) {
        if (!live || !d) return 'Inactivo';
        if (d.vigilancia && d.movimiento) return 'Movimiento reportado como alerta';
        return 'Presencia en sala (vigilancia desactivada)';
      }
    },
    esp32: {
      category: 'Unidad de Procesamiento',
      title: 'Microcontrolador ESP32 (Wokwi)',
      desc: 'Ejecuta FreeRTOS, procesa sensores, evalúa histéresis y prioridades, gobierna actuadores y publica el estado confirmado cada ~500 ms vía MQTT.',
      stateText: function (d, live) {
        if (!live || !d) return 'Esperando paquetes MQTT…';
        const modo = d.modoRemoto === true ? 'REMOTO WEB' : 'LOCAL WOKWI';
        return `Activo · Modo ${modo} · t=${(d.tiempo / 1000).toFixed(1)} s`;
      }
    },
    lcd: {
      category: 'Interfaz Local I2C',
      title: 'Pantalla Electrónica LCD 20×4',
      desc: 'Muestra localmente en 4 filas de 20 caracteres las lecturas térmicas, humedad, gas ADC, estado de vigilancia, compuerta y alerta prioritaria.',
      stateText: function (d, live) {
        if (!live || !d) return 'En espera de datos';
        return `Mostrando prioridad: ${d.alerta}`;
      }
    },
    leds: {
      category: 'Señalización Luminosa',
      title: 'Banco de 5 Indicadores LED',
      desc: 'Verde (Normal), Amarillo (Ambiental fijo o intermitente en fallo aislado DHT22), Rojo (Gases), Azul (Vigilancia activa) y Naranja (Movimiento vigilado).',
      stateText: function (d, live) {
        if (!live || !d) return 'Todos apagados (sin enlace)';
        const activos = [];
        if (d.alerta === 'NORMAL') activos.push('Verde');
        if (d.calor || d.humedadAnormal) activos.push('Amarillo fijo');
        else if (d.fallo) activos.push('Amarillo intermitente');
        if (d.gases) activos.push('Rojo');
        if (d.vigilancia) activos.push('Azul');
        if (d.vigilancia && d.movimiento) activos.push('Naranja');
        return activos.length ? activos.join(' + ') : 'Sin indicadores activos';
      }
    },
    alarma: {
      category: 'Actuador Acústico PWM',
      title: 'Alarma Sonora (Buzzer Piezoeléctrico)',
      desc: 'Emite frecuencias diferenciadas según prioridad: 1200 Hz (Gases), 900 Hz (Movimiento), 650 Hz (Ambiental) y 400 Hz (Fallo DHT22). Se silencia con ACK.',
      stateText: function (d, live) {
        if (!live || !d) return 'Silenciado (0 Hz)';
        if (d.reconocido && d.alerta !== 'NORMAL') return `Silenciado por ACK (${d.tono} Hz)`;
        return d.tono > 0 ? `Activo a ${d.tono} Hz` : 'En silencio (0 Hz)';
      }
    },
    sw_vigilancia: {
      category: 'Entrada de Control',
      title: 'Interruptor de Vigilancia',
      desc: 'Habilita o deshabilita la supervisión de seguridad del sensor PIR. En modo web puedes conmutarlo directamente desde el panel o desde esta ficha.',
      stateText: function (d, live) {
        if (!live || !d) return 'Sin confirmar';
        return d.vigilancia ? 'VIGILANCIA ACTIVADA' : 'VIGILANCIA DESACTIVADA';
      },
      actionLabel: function (snap) {
        if (!snap.webControlActive || !snap.live) return null;
        return snap.inputs.vigilancia ? 'Desactivar vigilancia' : 'Activar vigilancia';
      },
      onAction: function () {
        const chk = $('chkVigilancia');
        if (!chk || chk.disabled) return;
        chk.checked = !chk.checked;
        handleControlMutation();
      }
    },
    btn_ack: {
      category: 'Entrada de Control',
      title: 'Pulsador de Reconocimiento (ACK)',
      desc: 'Incrementa la secuencia de reconocimiento hacia el ESP32 para silenciar la alarma sonora de la condición vigente sin borrar la señalización visual.',
      stateText: function (d, live) {
        if (!live || !d) return 'Sin confirmar';
        return d.reconocido ? 'Alerta reconocida (ACK activo)' : 'Pendiente / Sin reconocimiento';
      },
      actionLabel: function (snap) {
        if (!snap.webControlActive || !snap.live) return null;
        return 'Enviar reconocimiento ACK';
      },
      onAction: function () {
        triggerAck();
      }
    },
    iluminacion: {
      category: 'Entorno Visual',
      title: 'Iluminación Ambiental Dinámica',
      desc: 'Luminarias LED lineales de techo y atmósfera reactiva que reflejan visualmente calor, condensación por humedad alta, sequedad o emergencia por gases.',
      stateText: function (d, live) {
        if (!live || !d) return 'Iluminación base en espera';
        if (d.gases) return 'Modo emergencia rojo activo';
        if (d.calor) return 'Resplandor cálido por temperatura alta';
        if (d.humedadAnormal) return 'Atmósfera alterada por humedad fuera de rango';
        return 'Iluminación blanca técnica nominal';
      }
    },
    canaletas: {
      category: 'Cableado Estructurado',
      title: 'Escalerilla y Canaletas EMT',
      desc: 'Separa ordenadamente los mazos de datos (fibra óptica y Cat6A) de las líneas de instrumentación que conectan sensores y servomotor al nodo ESP32.',
      stateText: function (d, live) {
        return live ? 'Bus I2C, ADC y GPIO transmitiendo' : 'Bus en espera de telemetría';
      }
    }
  };

  /* ==================== DEFINICIÓN DE LOS 9 ESCENARIOS UNIVERSITARIOS ==================== */
  const PRESETS = {
    1: {
      temp: 25,
      hum: 50,
      gas: 3000,
      vig: false,
      mov: false,
      fallo: false,
      fire: false
    },
    2: {
      temp: 40,
      hum: 50,
      gas: 3000,
      mov: false,
      fallo: false,
      fire: false
    },
    3: {
      temp: 25,
      hum: 85,
      gas: 3000,
      mov: false,
      fallo: false,
      fire: false
    },
    4: {
      temp: 25,
      hum: 50,
      gas: 4095,
      mov: false,
      fallo: false,
      fire: false
    },
    5: {
      temp: 65,
      hum: 50,
      gas: 4095,
      mov: false,
      fallo: false,
      fire: true
    },
    6: {
      temp: 25,
      hum: 50,
      gas: 3000,
      vig: true,
      mov: true,
      fallo: false,
      fire: false
    },
    7: {
      gas: 3000,
      mov: false,
      fallo: true,
      fire: false
    },
    8: {
      temp: 55,
      hum: 85,
      gas: 4095,
      vig: true,
      mov: true,
      fallo: false,
      fire: false
    },
    9: {
      temp: 25,
      hum: 50,
      gas: 3000,
      mov: false,
      fallo: false,
      fire: false
    }
  };

  /* ==================== ACTUALIZACIÓN VISUAL DE CONTROLES Y COMPARATIVA ==================== */
  function readDomInputs() {
    return {
      temperatura: parseFloat($('inputTemp').value),
      humedad: parseFloat($('inputHum').value),
      gas: parseInt($('inputGas').value, 10),
      vigilancia: $('chkVigilancia').checked,
      movimiento: $('chkMovimiento').checked,
      fallo: $('chkFalloDht').checked
    };
  }

  function writeDomInputs(values) {
    if (values.temp !== undefined) $('inputTemp').value = String(values.temp);
    if (values.hum !== undefined) $('inputHum').value = String(values.hum);
    if (values.gas !== undefined) $('inputGas').value = String(values.gas);
    if (values.vig !== undefined) $('chkVigilancia').checked = Boolean(values.vig);
    if (values.mov !== undefined) $('chkMovimiento').checked = Boolean(values.mov);
    if (values.fallo !== undefined) $('chkFalloDht').checked = Boolean(values.fallo);
    if (values.fire !== undefined) $('chkFireVisual').checked = Boolean(values.fire);
    refreshSliderOutputs();
  }

  function refreshSliderOutputs() {
    const t = parseFloat($('inputTemp').value);
    const h = parseFloat($('inputHum').value);
    const g = parseInt($('inputGas').value, 10);
    $('outTemp').textContent = `${t.toFixed(1)} °C`;
    $('outHum').textContent = `${h.toFixed(0)} %`;
    $('outGas').textContent = `${g} ADC`;
  }

  function highlightActivePreset(presetId) {
    uiState.activePreset = presetId;
    document.querySelectorAll('.preset-btn').forEach(function (btn) {
      btn.classList.toggle('is-active', Number(btn.dataset.preset) === presetId);
    });
  }

  function handleControlMutation(keepPresetId) {
    refreshSliderOutputs();
    if (!keepPresetId) {
      highlightActivePreset(null);
    }

    const domVals = readDomInputs();
    const fireChecked = $('chkFireVisual').checked;

    // Si el usuario baja manualmente temperatura o gases lejos de condiciones de incendio, apagar llama ilustrativa
    if (fireChecked && (domVals.temperatura < 45 || domVals.gas < 3600 || domVals.fallo)) {
      $('chkFireVisual').checked = false;
      simApi.setFireVisualScenario(false);
    } else {
      simApi.setFireVisualScenario(fireChecked && mqttApi.getSnapshot().webControlActive);
    }

    const snap = mqttApi.getSnapshot();
    simApi.setLocalPersonEntering(snap.webControlActive && domVals.movimiento);

    mqttApi.updateInputs(domVals, true);
  }

  function applyPresetScenario(presetNumber) {
    const cfg = PRESETS[presetNumber];
    if (!cfg) return;
    writeDomInputs(cfg);
    highlightActivePreset(presetNumber);

    const domVals = readDomInputs();
    const snap = mqttApi.getSnapshot();
    simApi.setFireVisualScenario(Boolean(cfg.fire && snap.webControlActive));
    simApi.setLocalPersonEntering(Boolean(snap.webControlActive && domVals.movimiento));
    mqttApi.updateInputs(domVals, true);
  }

  function triggerAck() {
    const ok = mqttApi.sendAck();
    if (ok) {
      refreshInspectorCard();
    }
  }

  function updateControlPanelState(snapshot, customFeedback) {
    $('clientIdTag').textContent = `ID: ${snapshot.clientId}`;

    const btnWeb = $('btnActivateWeb');
    const btnLocal = $('btnReturnLocal');
    const fieldset = $('webControlsFieldset');

    btnWeb.disabled = !snapshot.canControl || snapshot.webControlActive;
    btnLocal.disabled = !snapshot.canControl;
    fieldset.disabled = !snapshot.canControl || !snapshot.webControlActive;

    $('ackSeqLabel').textContent = `SEQ #${snapshot.ackSequence}`;
    $('lastSentPayload').textContent = snapshot.lastSentPayload;

    if (!snapshot.webControlActive) {
      $('chkFireVisual').checked = false;
      simApi.setFireVisualScenario(false);
      simApi.setLocalPersonEntering(false);
      highlightActivePreset(null);
    } else {
      simApi.setLocalPersonEntering(snapshot.inputs.movimiento);
    }

    const msgEl = $('modeFeedbackMsg');
    if (customFeedback) {
      msgEl.textContent = customFeedback;
    } else if (!snapshot.live) {
      msgEl.textContent = snapshot.isStale
        ? 'Comunicación detenida (> 6.5 s sin paquetes). Inicia Wokwi para habilitar controles.'
        : 'Esperando telemetría activa desde el ESP32 en Wokwi…';
    } else if (snapshot.webControlActive) {
      msgEl.textContent =
        snapshot.lastData && snapshot.lastData.modoRemoto
          ? 'Modo Web confirmado por el ESP32 · Envío periódico activo cada 1 s.'
          : 'Enviando trama remota al ESP32 · Esperando confirmación…';
    } else {
      msgEl.textContent = 'Observando modo local de Wokwi. Pulsa «Activar modo web» para tomar control.';
    }

    updateComparisonTable(snapshot);
    refreshInspectorCard();
  }

  function updateComparisonTable(snapshot) {
    const d = snapshot.lastData;
    const live = snapshot.live && d !== null;

    if (snapshot.webControlActive && snapshot.live) {
      $('sentTempText').textContent = snapshot.inputs.fallo ? 'Fallo sim.' : `${snapshot.inputs.temperatura.toFixed(1)} °C`;
      $('sentHumText').textContent = snapshot.inputs.fallo ? 'Fallo sim.' : `${snapshot.inputs.humedad.toFixed(0)} %`;
      $('sentGasText').textContent = `${snapshot.inputs.gas}`;
      $('sentSecText').textContent = `V:${snapshot.inputs.vigilancia ? 1 : 0} · M:${snapshot.inputs.movimiento ? 1 : 0}`;
    } else {
      $('sentTempText').textContent = 'Local';
      $('sentHumText').textContent = 'Local';
      $('sentGasText').textContent = 'Local';
      $('sentSecText').textContent = 'Local';
    }

    if (!live) {
      $('confTempText').textContent = '—';
      $('confHumText').textContent = '—';
      $('confGasText').textContent = '—';
      $('confSecText').textContent = '—';
      $('confActText').textContent = '—';
      return;
    }

    $('confTempText').textContent =
      d.fallo || d.temperatura === null ? '— (FALLO)' : `${d.temperatura.toFixed(1)} °C`;
    $('confHumText').textContent =
      d.fallo || d.humedad === null ? '— (FALLO)' : `${d.humedad.toFixed(1)} %`;
    $('confGasText').textContent = `${d.gas} (${Number(d.gasFiltrado || 0).toFixed(0)})`;
    $('confSecText').textContent = `${d.vigilancia ? 'VIG' : 'OFF'} · ${d.movimiento ? 'MOV' : 'SIN MOV'}`;
    $('confActText').textContent = `${d.compuerta || d.angulo >= 45 ? '90° Ab.' : '0° Cerr.'} · ${d.tono}Hz`;
  }

  /* ==================== BARRA SUPERIOR Y ETIQUETAS DE ESTADO ==================== */
  function updateTopTelemetry(snapshot, connStatus, connMessage) {
    const chip = $('mqttStatusChip');
    const txt = $('mqttStatusText');
    if (connStatus) chip.dataset.state = connStatus;
    if (connMessage) txt.textContent = connMessage;

    const d = snapshot.lastData;
    const live = snapshot.live && d !== null;

    $('staleDataBadge').hidden = !snapshot.isStale;

    if (!live) {
      $('confirmedModeBadge').dataset.mode = 'unknown';
      $('confirmedModeText').textContent = snapshot.isStale ? 'DATOS VENCIDOS' : 'SIN CONFIRMAR';
      $('priorityBanner').dataset.alert = 'WAITING';
      $('priorityAlertText').textContent = snapshot.isStale ? 'SIN TELEMETRÍA' : 'ESPERANDO DATOS';

      // Ocultar etiquetas activas cuando se pierde la comunicación
      ['tagNormal', 'tagCalor', 'tagHumAlta', 'tagHumBaja', 'tagGases', 'tagVigilancia', 'tagMovimiento', 'tagFallo', 'tagCompuerta', 'tagAck'].forEach(function (id) {
        $(id).hidden = true;
      });
      return;
    }

    $('lastPacketTime').textContent = new Date(snapshot.lastPacketMs).toLocaleTimeString('es-PE', { hour12: false });

    const isRemote = d.modoRemoto === true;
    $('confirmedModeBadge').dataset.mode = isRemote ? 'web' : 'local';
    $('confirmedModeText').textContent = isRemote ? 'REMOTO WEB' : 'LOCAL WOKWI';

    $('priorityBanner').dataset.alert = d.alerta;
    $('priorityAlertText').textContent = d.alerta;

    // Condiciones secundarias simultáneas
    const highHum = d.humedadAnormal && d.humedad !== null && d.humedad >= 50;
    const lowHum = d.humedadAnormal && d.humedad !== null && d.humedad < 50;

    $('tagNormal').hidden = d.alerta !== 'NORMAL';
    $('tagCalor').hidden = !d.calor;
    $('tagHumAlta').hidden = !highHum;
    $('tagHumBaja').hidden = !lowHum;
    $('tagGases').hidden = !d.gases;
    $('tagVigilancia').hidden = !d.vigilancia;
    $('tagMovimiento').hidden = !d.movimiento;
    $('tagFallo').hidden = !d.fallo;
    $('tagCompuerta').hidden = !(d.compuerta || d.angulo >= 45);
    $('tagAck').hidden = !d.reconocido;
  }

  /* ==================== GRÁFICOS EN TIEMPO REAL ==================== */
  function pushTelemetrySample(d) {
    const tempVal = d.fallo || d.temperatura === null ? null : d.temperatura;
    const humVal = d.fallo || d.humedad === null ? null : d.humedad;

    uiState.series.temp.push(tempVal);
    uiState.series.hum.push(humVal);
    uiState.series.gas.push(d.gas);
    uiState.series.gasFiltered.push(typeof d.gasFiltrado === 'number' ? d.gasFiltrado : d.gas);

    if (uiState.series.temp.length > MAX_SERIES_POINTS) {
      uiState.series.temp.shift();
      uiState.series.hum.shift();
      uiState.series.gas.shift();
      uiState.series.gasFiltered.shift();
    }

    const tempLabel = tempVal === null ? '— °C' : `${tempVal.toFixed(1)} °C`;
    const humLabel = humVal === null ? '— %' : `${humVal.toFixed(1)} %`;
    const gasLabel = `${d.gas} / ${Number(d.gasFiltrado || 0).toFixed(0)}`;

    $('metricTemp').textContent = tempLabel;
    $('metricHum').textContent = humLabel;
    $('metricGas').textContent = gasLabel;

    $('chartValTemp').textContent = tempLabel;
    $('chartValHum').textContent = humLabel;
    $('chartValGas').textContent = `${d.gas} ADC`;

    drawSeriesCanvas('chartTemp', uiState.series.temp, null, -40, 80, '#f59e0b', null);
    drawSeriesCanvas('chartHum', uiState.series.hum, null, 0, 100, '#38bdf8', null);
    drawSeriesCanvas('chartGas', uiState.series.gas, uiState.series.gasFiltered, 0, 4095, '#ef4444', '#7dd3fc');
  }

  function drawSeriesCanvas(canvasId, primaryData, secondaryData, minVal, maxVal, primaryColor, secondaryColor) {
    const canvas = $(canvasId);
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssW = canvas.clientWidth || 300;
    const cssH = canvas.clientHeight || 88;
    const w = Math.max(1, Math.round(cssW * dpr));
    const h = Math.max(1, Math.round(cssH * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }

    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.scale(dpr, dpr);

    const padX = 4;
    const padY = 8;
    const plotW = cssW - padX * 2;
    const plotH = cssH - padY * 2;

    // Líneas guía horizontales discretas
    ctx.strokeStyle = '#182536';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 3; i++) {
      const gy = padY + (plotH * i) / 3;
      ctx.beginPath();
      ctx.moveTo(padX, gy);
      ctx.lineTo(padX + plotW, gy);
      ctx.stroke();
    }

    if (!primaryData.length) {
      ctx.restore();
      return;
    }

    function mapY(v) {
      const norm = (v - minVal) / (maxVal - minVal);
      return padY + plotH * (1 - Math.min(1, Math.max(0, norm)));
    }

    function traceLine(arr, stroke, width) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = width;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      let penDown = false;
      const denom = Math.max(1, MAX_SERIES_POINTS - 1);
      const startOffset = MAX_SERIES_POINTS - arr.length;

      for (let i = 0; i < arr.length; i++) {
        const val = arr[i];
        if (val === null || !Number.isFinite(val)) {
          penDown = false;
          continue;
        }
        const x = padX + ((startOffset + i) / denom) * plotW;
        const y = mapY(val);
        if (!penDown) {
          ctx.moveTo(x, y);
          penDown = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    }

    if (secondaryData && secondaryColor) {
      traceLine(secondaryData, secondaryColor, 1.2);
    }
    traceLine(primaryData, primaryColor, 1.9);

    ctx.restore();
  }

  /* ==================== HISTORIAL DE EVENTOS DE SESIÓN ==================== */
  function appendSessionEvent(message, severity) {
    const timeStr = new Date().toLocaleTimeString('es-PE', { hour12: false });
    uiState.events.unshift({ time: timeStr, message, severity: severity || 'info' });
    if (uiState.events.length > MAX_LOG_ITEMS) {
      uiState.events.pop();
    }
    renderEventLog();
  }

  function renderEventLog() {
    const list = $('eventLogList');
    if (!list) return;
    list.innerHTML = '';

    if (!uiState.events.length) {
      const empty = document.createElement('li');
      empty.className = 'event-empty';
      empty.textContent = 'Historial limpio · Los próximos cambios recibidos por MQTT aparecerán aquí.';
      list.appendChild(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const ev of uiState.events) {
      const li = document.createElement('li');
      li.className = 'event-item';
      li.dataset.sev = ev.severity;

      const tSpan = document.createElement('span');
      tSpan.className = 'event-time';
      tSpan.textContent = ev.time;

      const mSpan = document.createElement('span');
      mSpan.className = 'event-msg';
      mSpan.textContent = ev.message;

      li.append(tSpan, mSpan);
      frag.appendChild(li);
    }
    list.appendChild(frag);
  }

  function recordStateTransitions(curr, prev) {
    if (!prev) {
      appendSessionEvent(
        `Telemetría inicial recibida · Estado: ${curr.alerta} · Modo ${curr.modoRemoto ? 'REMOTO WEB' : 'LOCAL WOKWI'}`,
        curr.alerta === 'NORMAL' ? 'ok' : 'warn'
      );
      return;
    }

    if (curr.modoRemoto !== prev.modoRemoto) {
      appendSessionEvent(
        curr.modoRemoto
          ? 'ESP32 confirmó cambio a MODO REMOTO WEB'
          : 'ESP32 retornó a MODO LOCAL WOKWI',
        'info'
      );
    }

    if (curr.alerta !== prev.alerta) {
      const sev =
        curr.alerta === 'ALERTA GASES' || curr.alerta === 'FALLO DHT22'
          ? 'critical'
          : curr.alerta === 'MOVIMIENTO'
            ? 'security'
            : curr.alerta === 'ALERTA AMBIENTAL'
              ? 'warn'
              : 'ok';
      appendSessionEvent(`Estado prioritario cambió de ${prev.alerta} a ${curr.alerta}`, sev);
    }

    if (curr.calor !== prev.calor) {
      appendSessionEvent(
        curr.calor ? 'Condición térmica elevada detectada (calor = true)' : 'Temperatura regresó a rango normal',
        curr.calor ? 'warn' : 'ok'
      );
    }

    if (curr.humedadAnormal !== prev.humedadAnormal) {
      appendSessionEvent(
        curr.humedadAnormal
          ? `Humedad fuera de rango confirmada (${curr.humedad !== null ? curr.humedad.toFixed(1) + ' %' : '—'})`
          : 'Humedad relativa estabilizada en rango normal',
        curr.humedadAnormal ? 'warn' : 'ok'
      );
    }

    if (curr.gases !== prev.gases) {
      appendSessionEvent(
        curr.gases
          ? `Concentración crítica de gases detectada (${curr.gas} ADC)`
          : 'Concentración de gases reducida bajo umbral',
        curr.gases ? 'critical' : 'ok'
      );
    }

    if (curr.fallo !== prev.fallo) {
      appendSessionEvent(
        curr.fallo ? 'Fallo de lectura en sensor DHT22 detectado' : 'Lecturas válidas restauradas en sensor DHT22',
        curr.fallo ? 'critical' : 'ok'
      );
    }

    if (curr.vigilancia !== prev.vigilancia) {
      appendSessionEvent(
        curr.vigilancia ? 'Vigilancia PIR activada' : 'Vigilancia PIR desactivada',
        'info'
      );
    }

    if (curr.movimiento !== prev.movimiento) {
      appendSessionEvent(
        curr.movimiento
          ? (curr.vigilancia ? 'Movimiento detectado con vigilancia activa' : 'Movimiento detectado (vigilancia inactiva)')
          : 'Zona supervisada sin movimiento',
        curr.movimiento && curr.vigilancia ? 'security' : 'info'
      );
    }

    const currOpen = curr.compuerta || curr.angulo >= 45;
    const prevOpen = prev.compuerta || prev.angulo >= 45;
    if (currOpen !== prevOpen) {
      appendSessionEvent(
        currOpen
          ? `Compuerta de ventilación abierta (${curr.angulo}°)`
          : `Compuerta de ventilación cerrada (${curr.angulo}°)`,
        'info'
      );
    }

    if (curr.reconocido !== prev.reconocido && curr.reconocido) {
      appendSessionEvent('Reconocimiento de alerta (ACK) confirmado por el ESP32', 'info');
    }
  }

  /* ==================== INSPECTOR CONTEXTUAL DE COMPONENTES ==================== */
  function selectRoomComponent(compKey, triggerInteractiveIfControl) {
    const info = COMPONENT_INFO[compKey];
    if (!info) return;

    uiState.selectedComponent = compKey;
    document.querySelectorAll('.interactive-target').forEach(function (el) {
      el.classList.toggle('is-selected', el.dataset.component === compKey);
    });

    // Si el usuario pulsa directamente el botón ACK o el switch de vigilancia del tablero en Modo Web, ejecuta también la acción
    const snap = mqttApi.getSnapshot();
    if (triggerInteractiveIfControl && snap.webControlActive && snap.live) {
      if (compKey === 'btn_ack' && typeof info.onAction === 'function') {
        info.onAction();
      } else if (compKey === 'sw_vigilancia' && typeof info.onAction === 'function') {
        info.onAction();
      }
    }

    refreshInspectorCard();
  }

  function refreshInspectorCard() {
    const card = $('componentInspector');
    if (!card || !uiState.selectedComponent) {
      if (card) card.hidden = true;
      return;
    }

    const info = COMPONENT_INFO[uiState.selectedComponent];
    if (!info) {
      card.hidden = true;
      return;
    }

    const snap = mqttApi.getSnapshot();
    $('inspectorCategory').textContent = info.category;
    $('inspectorTitle').textContent = info.title;
    $('inspectorDesc').textContent = info.desc;
    $('inspectorState').textContent = info.stateText(snap.lastData, snap.live, snap);

    const actionsWrap = $('inspectorActions');
    const quickBtn = $('inspectorQuickBtn');
    const label = typeof info.actionLabel === 'function' ? info.actionLabel(snap) : null;

    if (label && typeof info.onAction === 'function') {
      actionsWrap.hidden = false;
      quickBtn.textContent = label;
      quickBtn.onclick = info.onAction;
    } else {
      actionsWrap.hidden = true;
      quickBtn.onclick = null;
    }

    card.hidden = false;
  }

  function closeInspector() {
    uiState.selectedComponent = null;
    document.querySelectorAll('.interactive-target').forEach(function (el) {
      el.classList.remove('is-selected');
    });
    $('componentInspector').hidden = true;
  }

  /* ==================== EVENTOS DE UI Y ATAJOS DE TECLADO ==================== */
  function bindEvents() {
    // Botones de modo remoto / local
    $('btnActivateWeb').addEventListener('click', function () {
      const domVals = readDomInputs();
      mqttApi.activateWebMode(domVals);
      simApi.setFireVisualScenario($('chkFireVisual').checked);
      simApi.setLocalPersonEntering(domVals.movimiento);
    });

    $('btnReturnLocal').addEventListener('click', function () {
      $('chkFireVisual').checked = false;
      simApi.setFireVisualScenario(false);
      simApi.setLocalPersonEntering(false);
      mqttApi.returnToLocalMode();
    });

    // Deslizadores y switches
    ['inputTemp', 'inputHum', 'inputGas'].forEach(function (id) {
      $(id).addEventListener('input', function () {
        handleControlMutation(false);
      });
    });

    ['chkVigilancia', 'chkMovimiento', 'chkFalloDht'].forEach(function (id) {
      $(id).addEventListener('change', function () {
        handleControlMutation(false);
      });
    });

    $('chkFireVisual').addEventListener('change', function (ev) {
      if (ev.target.checked) {
        applyPresetScenario(5);
      } else {
        simApi.setFireVisualScenario(false);
        highlightActivePreset(null);
      }
    });

    // Botones rápidos de rango de humedad (Seco / Normal / Húmedo)
    document.querySelectorAll('[data-hum-quick]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if ($('webControlsFieldset').disabled) return;
        $('inputHum').value = btn.dataset.humQuick;
        handleControlMutation(false);
      });
    });

    // ACK y Restablecer
    $('btnAckAlert').addEventListener('click', triggerAck);

    $('btnResetNormal').addEventListener('click', function () {
      writeDomInputs({ temp: 25, hum: 50, gas: 3000, vig: false, mov: false, fallo: false, fire: false });
      highlightActivePreset(1);
      simApi.setFireVisualScenario(false);
      simApi.setLocalPersonEntering(false);
      mqttApi.updateInputs(readDomInputs(), true);
    });

    // 9 Escenarios preestablecidos
    document.querySelectorAll('.preset-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        const num = parseInt(btn.dataset.preset, 10);
        applyPresetScenario(num);
      });
    });

    // Selección interactiva de componentes del escenario SVG (ratón y teclado)
    document.querySelectorAll('.interactive-target').forEach(function (target) {
      target.addEventListener('click', function (ev) {
        ev.stopPropagation();
        selectRoomComponent(target.dataset.component, true);
      });
      target.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          selectRoomComponent(target.dataset.component, true);
        }
      });
    });

    $('sceneViewport').addEventListener('click', function (ev) {
      if (ev.target === $('serverRoomSvg') || ev.target.closest('#roomArchitecture')) {
        closeInspector();
      }
    });

    $('btnCloseInspector').addEventListener('click', closeInspector);

    // Minimizar / expandir réplica LCD ampliada
    $('btnToggleLcdZoom').addEventListener('click', function () {
      const widget = $('lcdHudWidget');
      const minimized = widget.classList.toggle('is-minimized');
      $('btnToggleLcdZoom').textContent = minimized ? '+' : '—';
    });

    // Audio Web API (desactivado inicialmente)
    $('btnAudioToggle').addEventListener('click', function () {
      toggleWebAudio();
    });

    $('audioVolume').addEventListener('input', function (ev) {
      simApi.setAudioVolume(ev.target.value);
    });

    // Reducir animaciones
    $('btnReducedMotion').addEventListener('click', function () {
      const next = !simApi.isReducedMotion();
      simApi.setReducedMotion(next);
      $('btnReducedMotion').setAttribute('aria-pressed', String(next));
    });

    // Leyenda modal
    $('btnLegend').addEventListener('click', function () {
      toggleLegendModal(true);
    });
    $('btnCloseLegend').addEventListener('click', function () {
      toggleLegendModal(false);
    });
    $('legendModal').addEventListener('click', function (ev) {
      if (ev.target === $('legendModal')) toggleLegendModal(false);
    });

    // Ocultar / mostrar panel lateral para exposición
    $('btnTogglePanel').addEventListener('click', toggleControlSidebar);

    // Modo pantalla completa
    $('btnFullscreen').addEventListener('click', toggleFullscreenMode);

    // Limpiar vista de historial
    $('btnClearLog').addEventListener('click', function () {
      uiState.events = [];
      renderEventLog();
    });

    // Cerrar aviso de pestaña múltiple
    $('dismissMultiTab').addEventListener('click', function () {
      $('multiTabBanner').hidden = true;
    });

    // Navegación global por teclado para exposiciones
    window.addEventListener('keydown', function (ev) {
      const tag = ev.target && ev.target.tagName ? ev.target.tagName.toLowerCase() : '';
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || ev.ctrlKey || ev.metaKey || ev.altKey) {
        if (ev.key === 'Escape') {
          toggleLegendModal(false);
          closeInspector();
        }
        return;
      }

      if (ev.key === 'Escape') {
        toggleLegendModal(false);
        closeInspector();
      } else if (ev.key === 'f' || ev.key === 'F') {
        ev.preventDefault();
        toggleFullscreenMode();
      } else if (ev.key === 'p' || ev.key === 'P') {
        ev.preventDefault();
        toggleControlSidebar();
      } else if (ev.key === 'm' || ev.key === 'M') {
        ev.preventDefault();
        toggleWebAudio();
      } else if (ev.key === 'l' || ev.key === 'L') {
        ev.preventDefault();
        const isHidden = $('legendModal').hidden;
        toggleLegendModal(isHidden);
      } else if (ev.key === 'k' || ev.key === 'K') {
        if (!$('webControlsFieldset').disabled) {
          ev.preventDefault();
          triggerAck();
        }
      } else if (ev.key >= '1' && ev.key <= '9') {
        if (!$('webControlsFieldset').disabled) {
          ev.preventDefault();
          applyPresetScenario(parseInt(ev.key, 10));
        }
      }
    });
  }

  function toggleWebAudio() {
    const enabled = simApi.setAudioEnabled(!simApi.isAudioEnabled());
    $('btnAudioToggle').setAttribute('aria-pressed', String(enabled));
    $('iconAudioOff').hidden = enabled;
    $('iconAudioOn').hidden = !enabled;
    $('audioBtnLabel').textContent = enabled ? 'Audio On' : 'Audio Off';
  }

  function toggleControlSidebar() {
    const collapsed = document.body.classList.toggle('panel-collapsed');
    $('btnTogglePanel').setAttribute('aria-pressed', String(collapsed));
    $('togglePanelText').textContent = collapsed ? 'Mostrar panel' : 'Ocultar panel';
    window.dispatchEvent(new Event('resize'));
  }

  function toggleLegendModal(open) {
    $('legendModal').hidden = !open;
    $('btnLegend').setAttribute('aria-expanded', String(open));
  }

  function toggleFullscreenMode() {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(function () {});
    } else if (document.exitFullscreen) {
      document.exitFullscreen().catch(function () {});
    }
  }

  /* ==================== INICIALIZACIÓN GENERAL ==================== */
  function bootstrap() {
    refreshSliderOutputs();
    simApi.init();
    if (simApi.isReducedMotion()) {
      $('btnReducedMotion').setAttribute('aria-pressed', 'true');
    }

    bindEvents();

    // Dibujar cuadrículas iniciales limpias en los 3 gráficos
    drawSeriesCanvas('chartTemp', [], null, -40, 80, '#f59e0b', null);
    drawSeriesCanvas('chartHum', [], null, 0, 100, '#38bdf8', null);
    drawSeriesCanvas('chartGas', [], [], 0, 4095, '#ef4444', '#7dd3fc');

    mqttApi.init({
      onConnectionChange: function (info) {
        updateTopTelemetry(info.snapshot, info.status, info.message);
        updateControlPanelState(info.snapshot);
        if (!info.snapshot.live) {
          simApi.applyState(null, false, info.snapshot.isStale);
        }
      },

      onStatePacket: function (currData, prevData, snapshot) {
        $('lastReceivedJson').textContent = JSON.stringify(currData, null, 2);
        updateTopTelemetry(snapshot, 'live', 'Enlace activo con Wokwi');
        updateControlPanelState(snapshot);
        simApi.applyState(currData, true, false);
        pushTelemetrySample(currData);
        recordStateTransitions(currData, prevData);
        refreshInspectorCard();
      },

      onStale: function (snapshot, reason) {
        appendSessionEvent(reason + ' · Animaciones activas y audio detenidos.', 'warn');
        updateTopTelemetry(snapshot, snapshot.brokerConnected ? 'stale' : 'offline', reason);
        updateControlPanelState(snapshot);
        simApi.applyState(null, false, true);
      },

      onControlChange: function (snapshot, feedbackMsg) {
        updateControlPanelState(snapshot, feedbackMsg);
      },

      onMultiTabDetected: function () {
        $('multiTabBanner').hidden = false;
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap);
  } else {
    bootstrap();
  }
})();
