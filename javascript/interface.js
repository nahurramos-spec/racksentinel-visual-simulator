(function () {
  'use strict';

  const mqttApi = window.RackSentinel.mqtt;
  const simApi = window.RackSentinel.simulation;

  const uiState = {
    selectedComponent: null
  };

  function $(id) {
    return document.getElementById(id);
  }

  /* ==================== COMPONENTES SELECCIONABLES DE LA SALA ==================== */
  const COMPONENT_INFO = {
    rack: {
      category: 'Infraestructura',
      title: 'Rack Principal 42U',
      desc: 'Servidores institucionales, almacenamiento RAID y UPS supervisados térmicamente.',
      stateText: function (d, live) {
        if (!live || !d) return 'Sin conexión';
        if (d.gases) return 'Alerta crítica por gases';
        if (d.calor) return `Sobrecalentamiento (${d.temperatura !== null ? d.temperatura.toFixed(1) + ' °C' : '—'})`;
        return 'Normal';
      }
    },
    gabinete: {
      category: 'Comunicaciones',
      title: 'Gabinete de Red 19"',
      desc: 'Fibra óptica, patch panel Cat6A, switch gestionable y router de borde.',
      stateText: function (d, live) {
        return live && d ? 'Operativo' : 'Sin enlace';
      }
    },
    compuerta: {
      category: 'Actuador',
      title: 'Compuerta de Ventilación',
      desc: 'Accionada por servomotor desde el ESP32 según las condiciones ambientales y de gases.',
      stateText: function (d, live) {
        if (!live || !d) return 'Sin conexión';
        return (d.compuerta || d.angulo >= 45) ? `Abierta (${d.angulo}°)` : `Cerrada (${d.angulo}°)`;
      }
    },
    rejillas: {
      category: 'Climatización',
      title: 'Rejillas de Ventilación',
      desc: 'Impulsión en piso técnico y retorno mural para circulación de aire.',
      stateText: function (d, live) {
        if (!live || !d) return 'Sin datos';
        return (d.compuerta || d.angulo >= 45) ? 'Flujo activo' : 'En reposo';
      }
    },
    dht22: {
      category: 'Sensor Ambiental',
      title: 'Sensor DHT22',
      desc: 'Mide temperatura y humedad relativa. Ante lecturas inválidas reporta fallo sin usar ceros.',
      stateText: function (d, live) {
        if (!live || !d) return '— °C · — %';
        if (d.fallo || d.temperatura === null || d.humedad === null) return 'Fallo (--.- °C · --.- %)';
        return `${d.temperatura.toFixed(1)} °C · ${d.humedad.toFixed(1)} %`;
      },
      actionLabel: function (snap) {
        if (!snap.webControlActive || !snap.live) return null;
        return snap.inputs.fallo ? 'Restaurar DHT22' : 'Simular fallo';
      },
      onAction: function () {
        const chk = $('chkFalloDht');
        if (!chk || chk.disabled) return;
        chk.checked = !chk.checked;
        handleControlMutation(true);
      }
    },
    mq2: {
      category: 'Sensor de Gases',
      title: 'Sensor MQ-2',
      desc: 'Lectura analógica ADC (0–4095) con filtrado en el ESP32 para detección de humo y gases.',
      stateText: function (d, live) {
        if (!live || !d) return '— ADC';
        return `${d.gas} ADC${d.gases ? ' · ALERTA' : ''}`;
      }
    },
    pir: {
      category: 'Seguridad',
      title: 'Sensor PIR',
      desc: 'Detecta movimiento en el acceso y genera alerta cuando la vigilancia está activa.',
      stateText: function (d, live) {
        if (!live || !d) return 'Sin datos';
        if (!d.vigilancia) return 'Vigilancia inactiva';
        return d.movimiento ? 'Movimiento detectado' : 'Supervisando zona';
      }
    },
    puerta: {
      category: 'Acceso',
      title: 'Puerta de Sala',
      desc: 'Ingreso a la sala supervisada por el sensor PIR.',
      stateText: function (d, live, snap) {
        const open = live && ((snap.webControlActive && snap.inputs.movimiento) || (d && d.movimiento));
        return open ? 'Abierta' : 'Cerrada';
      },
      actionLabel: function (snap) {
        if (!snap.webControlActive || !snap.live) return null;
        return snap.inputs.movimiento ? 'Cerrar acceso' : 'Simular ingreso';
      },
      onAction: function () {
        const chk = $('chkMovimiento');
        if (!chk || chk.disabled) return;
        chk.checked = !chk.checked;
        handleControlMutation(true);
      }
    },
    persona: {
      category: 'Presencia',
      title: 'Persona en Sala',
      desc: 'El sensor PIR registra movimiento físico sin clasificar identidad automáticamente.',
      stateText: function (d, live) {
        if (!live || !d) return 'Inactivo';
        return d.vigilancia && d.movimiento ? 'Alerta de movimiento' : 'Sin alerta activa';
      }
    },
    esp32: {
      category: 'Controlador',
      title: 'Nodo ESP32 (Wokwi)',
      desc: 'Procesa entradas, determina prioridades, controla actuadores y publica estado vía MQTT.',
      stateText: function (d, live) {
        if (!live || !d) return 'Desconectado';
        return d.modoRemoto ? 'Control Web activo' : 'Modo Local Wokwi';
      }
    },
    lcd: {
      category: 'Pantalla Local',
      title: 'Pantalla LCD 20×4',
      desc: 'Visualiza lecturas, estado de vigilancia, compuerta y alerta prioritaria.',
      stateText: function (d, live) {
        return live && d ? d.alerta : 'Esperando enlace';
      }
    },
    leds: {
      category: 'Señalización',
      title: 'Indicadores LED',
      desc: 'Verde (Normal), Amarillo (Ambiental / parpadeo en fallo), Rojo (Gases), Azul (Vigilancia), Naranja (Movimiento).',
      stateText: function (d, live) {
        if (!live || !d) return 'Apagados';
        const list = [];
        if (d.alerta === 'NORMAL') list.push('Verde');
        if (d.calor || d.humedadAnormal) list.push('Amarillo');
        else if (d.fallo) list.push('Amarillo intermitente');
        if (d.gases) list.push('Rojo');
        if (d.vigilancia) list.push('Azul');
        if (d.vigilancia && d.movimiento) list.push('Naranja');
        return list.join(' · ') || 'Apagados';
      }
    },
    alarma: {
      category: 'Alarma',
      title: 'Buzzer en Wokwi',
      desc: 'Representa visualmente el estado de la alarma sonora emitida por el simulador de Wokwi.',
      stateText: function (d, live) {
        if (!live || !d) return '0 Hz';
        if (d.reconocido && d.alerta !== 'NORMAL') return 'Silenciado (ACK)';
        return `${d.tono} Hz`;
      }
    },
    sw_vigilancia: {
      category: 'Control',
      title: 'Interruptor Vigilancia',
      desc: 'Activa o desactiva la supervisión del sensor PIR.',
      stateText: function (d, live) {
        if (!live || !d) return 'Sin datos';
        return d.vigilancia ? 'Activa' : 'Inactiva';
      },
      actionLabel: function (snap) {
        if (!snap.webControlActive || !snap.live) return null;
        return snap.inputs.vigilancia ? 'Desactivar' : 'Activar';
      },
      onAction: function () {
        const chk = $('chkVigilancia');
        if (!chk || chk.disabled) return;
        chk.checked = !chk.checked;
        handleControlMutation(true);
      }
    },
    btn_ack: {
      category: 'Control',
      title: 'Pulsador ACK',
      desc: 'Reconoce la alerta vigente en el ESP32.',
      stateText: function (d, live) {
        if (!live || !d) return 'Sin datos';
        return d.reconocido ? 'Reconocida' : 'Pendiente';
      },
      actionLabel: function (snap) {
        if (!snap.webControlActive || !snap.live) return null;
        return 'Enviar ACK';
      },
      onAction: function () {
        triggerAck();
      }
    },
    iluminacion: {
      category: 'Ambiente',
      title: 'Iluminación Ambiental',
      desc: 'Refleja visualmente condiciones normales, calor, humedad o emergencia por gases.',
      stateText: function (d, live) {
        if (!live || !d) return 'En espera';
        return d.alerta;
      }
    },
    canaletas: {
      category: 'Instalación',
      title: 'Canaletas y Cableado',
      desc: 'Conducción organizada de datos e instrumentación hacia el nodo ESP32.',
      stateText: function (d, live) {
        return live ? 'Enlace activo' : 'En espera';
      }
    }
  };

  /* ==================== ESCENARIOS COMPACTOS ==================== */
  const PRESETS = {
    1:  { temp: 25, hum: 50, gas: 3000, vig: false, mov: false, fallo: false, fire: false },
    2:  { temp: 40, hum: 50, gas: 3000, mov: false, fallo: false, fire: false },
    3:  { temp: 25, hum: 85, gas: 3000, mov: false, fallo: false, fire: false },
    4:  { temp: 25, hum: 50, gas: 4095, mov: false, fallo: false, fire: false },
    5:  { temp: 65, hum: 50, gas: 4095, mov: false, fallo: false, fire: true },
    6:  { temp: 25, hum: 50, gas: 3000, vig: true,  mov: true,  fallo: false, fire: false },
    7:  { gas: 3000, mov: false, fallo: true, fire: false },
    8:  { temp: 55, hum: 85, gas: 4095, vig: true,  mov: true,  fallo: false, fire: false },
    9:  { temp: 25, hum: 50, gas: 3000, mov: false, fallo: false, fire: false },
    10: { temp: 25, hum: 18, gas: 3000, mov: false, fallo: false, fire: false }
  };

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

  function handleControlMutation(resetSelect) {
    refreshSliderOutputs();
    if (resetSelect) {
      $('presetSelect').value = '';
    }

    const domVals = readDomInputs();
    const fireChecked = $('chkFireVisual').checked;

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

    const domVals = readDomInputs();
    const snap = mqttApi.getSnapshot();
    simApi.setFireVisualScenario(Boolean(cfg.fire && snap.webControlActive));
    simApi.setLocalPersonEntering(Boolean(snap.webControlActive && domVals.movimiento));
    mqttApi.updateInputs(domVals, true);
  }

  function triggerAck() {
    if (mqttApi.sendAck()) {
      refreshInspectorCard();
    }
  }

  /* ==================== SINCRONIZACIÓN VISUAL DE INTERFAZ ==================== */
  function updateUiState(snapshot, connStatus) {
    // 1. Barra superior minimalista
    const chip = $('mqttStatusChip');
    const statusTxt = $('mqttStatusText');
    const banner = $('priorityBanner');
    const alertTxt = $('priorityAlertText');

    const d = snapshot.lastData;
    const live = snapshot.live && d !== null;

    if (live) {
      chip.dataset.state = 'live';
      statusTxt.textContent = 'Conectado';
      banner.dataset.alert = d.alerta;
      alertTxt.textContent = d.alerta;
    } else if (snapshot.isStale) {
      chip.dataset.state = 'stale';
      statusTxt.textContent = 'Sin datos';
      banner.dataset.alert = 'WAITING';
      alertTxt.textContent = 'SIN DATOS';
    } else if (connStatus === 'offline') {
      chip.dataset.state = 'offline';
      statusTxt.textContent = 'Desconectado';
      banner.dataset.alert = 'WAITING';
      alertTxt.textContent = 'SIN CONEXIÓN';
    } else {
      chip.dataset.state = 'connecting';
      statusTxt.textContent = 'Conectando…';
      banner.dataset.alert = 'WAITING';
      alertTxt.textContent = 'ESPERANDO';
    }

    // 2. Selector compacto de modo (Wokwi vs Web) y habilitación de controles
    const btnWeb = $('btnActivateWeb');
    const btnLocal = $('btnReturnLocal');
    const fieldset = $('webControlsFieldset');

    btnWeb.disabled = !snapshot.canControl;
    btnLocal.disabled = !snapshot.canControl;
    btnWeb.classList.toggle('is-active', snapshot.webControlActive);
    btnLocal.classList.toggle('is-active', !snapshot.webControlActive);

    fieldset.disabled = !snapshot.canControl || !snapshot.webControlActive;

    if (!snapshot.webControlActive) {
      $('chkFireVisual').checked = false;
      $('presetSelect').value = '';
      simApi.setFireVisualScenario(false);
      simApi.setLocalPersonEntering(false);
    } else {
      simApi.setLocalPersonEntering(snapshot.inputs.movimiento);
    }

    refreshInspectorCard();
  }

  /* ==================== INSPECTOR CONTEXTUAL DE COMPONENTES ==================== */
  function selectRoomComponent(compKey, executeInteractive) {
    const info = COMPONENT_INFO[compKey];
    if (!info) return;

    uiState.selectedComponent = compKey;
    document.querySelectorAll('.interactive-target').forEach(function (el) {
      el.classList.toggle('is-selected', el.dataset.component === compKey);
    });

    const snap = mqttApi.getSnapshot();
    if (executeInteractive && snap.webControlActive && snap.live) {
      if ((compKey === 'btn_ack' || compKey === 'sw_vigilancia') && typeof info.onAction === 'function') {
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

  function toggleFullscreenMode() {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(function () {});
    } else if (document.exitFullscreen) {
      document.exitFullscreen().catch(function () {});
    }
  }

  /* ==================== EVENTOS ==================== */
  function bindEvents() {
    $('btnActivateWeb').addEventListener('click', function () {
      if (mqttApi.getSnapshot().webControlActive) return;
      const domVals = readDomInputs();
      mqttApi.activateWebMode(domVals);
      simApi.setFireVisualScenario($('chkFireVisual').checked);
      simApi.setLocalPersonEntering(domVals.movimiento);
    });

    $('btnReturnLocal').addEventListener('click', function () {
      $('chkFireVisual').checked = false;
      $('presetSelect').value = '';
      simApi.setFireVisualScenario(false);
      simApi.setLocalPersonEntering(false);
      mqttApi.returnToLocalMode();
    });

    $('presetSelect').addEventListener('change', function (ev) {
      const id = parseInt(ev.target.value, 10);
      if (id) applyPresetScenario(id);
    });

    ['inputTemp', 'inputHum', 'inputGas'].forEach(function (id) {
      $(id).addEventListener('input', function () {
        handleControlMutation(true);
      });
    });

    ['chkVigilancia', 'chkMovimiento', 'chkFalloDht'].forEach(function (id) {
      $(id).addEventListener('change', function () {
        handleControlMutation(true);
      });
    });

    $('chkFireVisual').addEventListener('change', function (ev) {
      if (ev.target.checked) {
        $('presetSelect').value = '5';
        applyPresetScenario(5);
      } else {
        $('presetSelect').value = '';
        simApi.setFireVisualScenario(false);
      }
    });

    $('btnAckAlert').addEventListener('click', triggerAck);

    $('btnResetNormal').addEventListener('click', function () {
      $('presetSelect').value = '1';
      applyPresetScenario(1);
    });

    $('btnFullscreen').addEventListener('click', toggleFullscreenMode);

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

    window.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') {
        closeInspector();
      }
    });
  }

  function bootstrap() {
    refreshSliderOutputs();
    simApi.init();
    bindEvents();

    mqttApi.init({
      onConnectionChange: function (info) {
        updateUiState(info.snapshot, info.status);
        if (!info.snapshot.live) {
          simApi.applyState(null, false, info.snapshot.isStale);
        }
      },

      onStatePacket: function (currData, _prevData, snapshot) {
        updateUiState(snapshot, 'live');
        simApi.applyState(currData, true, false);
        refreshInspectorCard();
      },

      onStale: function (snapshot) {
        updateUiState(snapshot, snapshot.brokerConnected ? 'stale' : 'offline');
        simApi.applyState(null, false, true);
      },

      onControlChange: function (snapshot) {
        updateUiState(snapshot);
      },

      onMultiTabDetected: function () {}
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap);
  } else {
    bootstrap();
  }
})();
