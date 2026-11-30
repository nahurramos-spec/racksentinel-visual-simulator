(function () {
  'use strict';

  window.RackSentinel = window.RackSentinel || {};

  const BROKER_URL = 'wss://broker.emqx.io:8084/mqtt';
  const TOPIC_ESTADO = 'racksentinel/grupo6/482102637690034177/estado';
  const TOPIC_CONTROL = 'racksentinel/grupo6/482102637690034177/control-ba22b02bfc';

  const STALE_TIMEOUT_MS = 6500;
  const HEARTBEAT_INTERVAL_MS = 1000;
  const REMOTE_CONFIRM_TIMEOUT_MS = 6000;

  const clientId = 'rack-sim-' + Math.random().toString(16).slice(2, 10);

  const state = {
    client: null,
    clientId,
    brokerConnected: false,
    subscribed: false,
    lastPacketMs: 0,
    lastData: null,
    isStale: false,
    webControlActive: false,
    webActivationMs: 0,
    ackSequence: 0,
    lastSentPayload: '—',
    inputs: {
      temperatura: 25,
      humedad: 50,
      gas: 3000,
      vigilancia: false,
      movimiento: false,
      fallo: false
    }
  };

  let listeners = {
    onConnectionChange: function () {},
    onStatePacket: function () {},
    onStale: function () {},
    onControlChange: function () {},
    onMultiTabDetected: function () {}
  };

  let heartbeatTimer = null;
  let tabChannel = null;

  function clampNumber(val, min, max, fallback) {
    const num = Number(val);
    if (!Number.isFinite(num)) return fallback;
    return Math.min(max, Math.max(min, num));
  }

  function formatFloatClean(val) {
    const rounded = Math.round(val * 10) / 10;
    return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  }

  function validateIncomingState(raw) {
    if (!raw || typeof raw !== 'object') return false;
    if (typeof raw.alerta !== 'string' || typeof raw.tiempo !== 'number' || !Number.isFinite(raw.tiempo)) {
      return false;
    }
    const validTemp = raw.temperatura === null || (typeof raw.temperatura === 'number' && Number.isFinite(raw.temperatura));
    const validHum = raw.humedad === null || (typeof raw.humedad === 'number' && Number.isFinite(raw.humedad));
    if (!validTemp || !validHum) return false;

    if (typeof raw.gas !== 'number' || !Number.isFinite(raw.gas)) return false;
    if (typeof raw.angulo !== 'number' || !Number.isFinite(raw.angulo)) return false;
    if (typeof raw.tono !== 'number' || !Number.isFinite(raw.tono)) return false;

    const boolFields = ['vigilancia', 'movimiento', 'calor', 'humedadAnormal', 'gases', 'fallo', 'compuerta', 'reconocido'];
    for (const key of boolFields) {
      if (typeof raw[key] !== 'boolean') return false;
    }
    return true;
  }

  function isLive() {
    return (
      state.brokerConnected &&
      state.subscribed &&
      state.lastPacketMs > 0 &&
      Date.now() - state.lastPacketMs < STALE_TIMEOUT_MS
    );
  }

  function canControlRemote() {
    return isLive() && state.lastData !== null && typeof state.lastData.modoRemoto === 'boolean';
  }

  function buildControlPayload() {
    const t = formatFloatClean(clampNumber(state.inputs.temperatura, -40, 80, 25));
    const h = formatFloatClean(clampNumber(state.inputs.humedad, 0, 100, 50));
    const g = String(Math.round(clampNumber(state.inputs.gas, 0, 4095, 3000)));
    const vig = state.inputs.vigilancia ? '1' : '0';
    const mov = state.inputs.movimiento ? '1' : '0';
    const fal = state.inputs.fallo ? '1' : '0';
    const ack = String(state.ackSequence >>> 0);
    return ['R', t, h, g, vig, mov, fal, ack].join(',');
  }

  function publishControlFrame() {
    if (!state.webControlActive || !isLive() || !state.client || !state.client.connected) {
      return false;
    }
    const payload = buildControlPayload();
    state.client.publish(TOPIC_CONTROL, payload, { qos: 0, retain: false });
    state.lastSentPayload = payload;
    listeners.onControlChange(getSnapshot());
    return true;
  }

  function dropWebControlLocally(reasonMessage) {
    const wasActive = state.webControlActive;
    state.webControlActive = false;
    state.webActivationMs = 0;
    if (wasActive || reasonMessage) {
      listeners.onControlChange(getSnapshot(), reasonMessage || null);
    }
  }

  function activateWebMode(initialInputs) {
    if (!canControlRemote()) return false;
    if (initialInputs && typeof initialInputs === 'object') {
      applyInputPatch(initialInputs);
    }
    state.ackSequence = Math.floor(Math.random() * 800000000) + 100000;
    state.webControlActive = true;
    state.webActivationMs = Date.now();
    if (tabChannel) {
      tabChannel.postMessage({ type: 'control-claimed', sender: clientId });
    }
    publishControlFrame();
    return true;
  }

  function returnToLocalMode() {
    state.webControlActive = false;
    state.webActivationMs = 0;
    if (state.client && state.client.connected) {
      state.client.publish(TOPIC_CONTROL, 'L', { qos: 0, retain: false });
      state.lastSentPayload = 'L';
    }
    listeners.onControlChange(getSnapshot(), 'Solicitud enviada: el ESP32 opera nuevamente con los controles locales de Wokwi.');
  }

  function applyInputPatch(patch) {
    if (patch.temperatura !== undefined) {
      state.inputs.temperatura = clampNumber(patch.temperatura, -40, 80, state.inputs.temperatura);
    }
    if (patch.humedad !== undefined) {
      state.inputs.humedad = clampNumber(patch.humedad, 0, 100, state.inputs.humedad);
    }
    if (patch.gas !== undefined) {
      state.inputs.gas = Math.round(clampNumber(patch.gas, 0, 4095, state.inputs.gas));
    }
    if (patch.vigilancia !== undefined) {
      state.inputs.vigilancia = Boolean(patch.vigilancia);
    }
    if (patch.movimiento !== undefined) {
      state.inputs.movimiento = Boolean(patch.movimiento);
    }
    if (patch.fallo !== undefined) {
      state.inputs.fallo = Boolean(patch.fallo);
    }
  }

  function updateInputs(patch, sendImmediately = true) {
    applyInputPatch(patch || {});
    if (sendImmediately && state.webControlActive && isLive()) {
      publishControlFrame();
    } else {
      listeners.onControlChange(getSnapshot());
    }
  }

  function sendAck() {
    if (!state.webControlActive || !isLive()) return false;
    state.ackSequence = (state.ackSequence + 1) >>> 0;
    return publishControlFrame();
  }

  function getSnapshot() {
    return {
      clientId: state.clientId,
      brokerConnected: state.brokerConnected,
      subscribed: state.subscribed,
      live: isLive(),
      canControl: canControlRemote(),
      isStale: state.isStale,
      lastPacketMs: state.lastPacketMs,
      lastData: state.lastData,
      webControlActive: state.webControlActive,
      ackSequence: state.ackSequence,
      lastSentPayload: state.lastSentPayload,
      inputs: { ...state.inputs }
    };
  }

  function setupMultiTabGuard() {
    if (typeof BroadcastChannel === 'undefined') return;
    try {
      tabChannel = new BroadcastChannel('racksentinel_simulator_session');
      tabChannel.onmessage = function (ev) {
        const msg = ev.data;
        if (!msg || msg.sender === clientId) return;
        if (msg.type === 'hello') {
          tabChannel.postMessage({ type: 'present', sender: clientId });
          listeners.onMultiTabDetected();
        } else if (msg.type === 'present' || msg.type === 'control-claimed') {
          listeners.onMultiTabDetected();
          if (msg.type === 'control-claimed' && state.webControlActive) {
            dropWebControlLocally('Otra pestaña asumió el control remoto. Se liberó esta sesión para evitar colisiones.');
          }
        }
      };
      tabChannel.postMessage({ type: 'hello', sender: clientId });
    } catch (_) {
      tabChannel = null;
    }
  }

  function init(customListeners) {
    listeners = Object.assign(listeners, customListeners || {});
    setupMultiTabGuard();

    if (typeof window.mqtt === 'undefined') {
      listeners.onConnectionChange({
        status: 'offline',
        message: 'No se pudo cargar MQTT.js. Verifica tu conexión a internet.',
        snapshot: getSnapshot()
      });
      return;
    }

    const client = window.mqtt.connect(BROKER_URL, {
      clientId,
      clean: true,
      reconnectPeriod: 3000,
      connectTimeout: 10000,
      queueQoSZero: false
    });

    state.client = client;

    client.on('connect', function () {
      state.brokerConnected = true;
      state.subscribed = false;
      state.lastPacketMs = 0;
      state.lastData = null;
      state.isStale = false;
      dropWebControlLocally();

      listeners.onConnectionChange({
        status: 'connecting',
        message: 'Conectado a EMQX · Suscribiendo canal de estado…',
        snapshot: getSnapshot()
      });

      client.subscribe(TOPIC_ESTADO, { qos: 0 }, function (err, granted) {
        const ok = !err && Array.isArray(granted) && granted.length > 0 && granted[0].qos !== 128;
        state.subscribed = ok;
        if (ok) {
          listeners.onConnectionChange({
            status: 'connecting',
            message: 'Suscrito a EMQX · Esperando telemetría de Wokwi…',
            snapshot: getSnapshot()
          });
        } else {
          listeners.onConnectionChange({
            status: 'offline',
            message: 'Error al suscribirse al canal de estado en EMQX.',
            snapshot: getSnapshot()
          });
        }
      });
    });

    client.on('message', function (topic, payloadBuffer) {
      if (topic !== TOPIC_ESTADO) return;

      let parsed;
      try {
        parsed = JSON.parse(payloadBuffer.toString());
      } catch (_) {
        return;
      }

      if (!validateIncomingState(parsed)) return;

      const prevData = state.lastData;
      state.lastPacketMs = Date.now();
      state.lastData = parsed;
      state.isStale = false;

      if (
        state.webControlActive &&
        parsed.modoRemoto === false &&
        Date.now() - state.webActivationMs > REMOTE_CONFIRM_TIMEOUT_MS
      ) {
        dropWebControlLocally('El ESP32 retornó a modo local o no confirmó el enlace remoto. Puedes reactivarlo cuando desees.');
      }

      listeners.onConnectionChange({
        status: 'live',
        message:
          typeof parsed.modoRemoto === 'boolean'
            ? 'Enlace activo con Wokwi'
            : 'Datos recibidos (firmware sin campo modoRemoto)',
        snapshot: getSnapshot()
      });

      listeners.onStatePacket(parsed, prevData, getSnapshot());
    });

    client.on('reconnect', function () {
      listeners.onConnectionChange({
        status: 'connecting',
        message: 'Reintentando conexión con broker.emqx.io…',
        snapshot: getSnapshot()
      });
    });

    client.on('close', function () {
      state.brokerConnected = false;
      state.subscribed = false;
      state.lastPacketMs = 0;
      state.lastData = null;
      dropWebControlLocally('Conexión cerrada. El control remoto no se reactivará sin tu autorización.');
      listeners.onConnectionChange({
        status: 'offline',
        message: 'Conexión MQTT cerrada · Reconectando…',
        snapshot: getSnapshot()
      });
      listeners.onStale(getSnapshot(), 'Conexión WebSocket interrumpida');
    });

    client.on('error', function (err) {
      listeners.onConnectionChange({
        status: 'offline',
        message: 'Error MQTT: ' + (err && err.message ? err.message : 'fallo de red'),
        snapshot: getSnapshot()
      });
    });

    if (heartbeatTimer) clearInterval(heartbeatTimer);
    heartbeatTimer = setInterval(function () {
      if (state.lastPacketMs > 0 && Date.now() - state.lastPacketMs >= STALE_TIMEOUT_MS && !state.isStale) {
        state.isStale = true;
        state.lastData = null;
        dropWebControlLocally('Sin mensajes del ESP32 durante 6.5 s. Controles desactivados por seguridad.');
        listeners.onConnectionChange({
          status: 'stale',
          message: 'Sin datos recientes de Wokwi',
          snapshot: getSnapshot()
        });
        listeners.onStale(getSnapshot(), 'Sin datos recientes de Wokwi (> 6.5 s)');
      }

      if (state.webControlActive && isLive()) {
        publishControlFrame();
      }
    }, HEARTBEAT_INTERVAL_MS);

    window.addEventListener('pagehide', function () {
      if (state.webControlActive && state.client && state.client.connected) {
        state.client.publish(TOPIC_CONTROL, 'L', { qos: 0, retain: false });
      }
      state.webControlActive = false;
    });
  }

  window.RackSentinel.mqtt = {
    BROKER_URL,
    TOPIC_ESTADO,
    TOPIC_CONTROL,
    init,
    isLive,
    getSnapshot,
    activateWebMode,
    returnToLocalMode,
    updateInputs,
    sendAck
  };
})();
