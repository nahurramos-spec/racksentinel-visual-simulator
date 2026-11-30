# RackSentinel — Simulador Web 2D Interactivo

Simulación gráfica 2D en tiempo real de una sala de servidores institucional monitoreada por un nodo **ESP32 en Wokwi**, desarrollada para el curso universitario de **Arquitectura de Computadoras**.

- **Simulador web desplegado (GitHub Pages):** [https://nahurramos-spec.github.io/racksentinel-visual-simulator/](https://nahurramos-spec.github.io/racksentinel-visual-simulator/)
- **Repositorio oficial:** [https://github.com/nahurramos-spec/racksentinel-visual-simulator](https://github.com/nahurramos-spec/racksentinel-visual-simulator)
- **Proyecto original en Wokwi:** [https://wokwi.com/projects/482102637690034177](https://wokwi.com/projects/482102637690034177)

## Arquitectura y Principio de Funcionamiento

El microcontrolador **ESP32** continúa siendo la única entidad responsable de evaluar umbrales, histéresis, prioridades de alerta y gobierno de actuadores:

1. **Web → ESP32 (`MQTT Control`):** Cuando el usuario activa voluntariamente el **Modo Web**, la interfaz publica tramas compactas cada segundo e inmediatamente ante cualquier ajuste de control.
2. **ESP32 → Web (`MQTT Estado`):** El firmware en Wokwi procesa las condiciones y publica cada ~500 ms el estado confirmado en formato JSON.
3. **Representación Gráfica Fiel:** La apertura/cierre de la compuerta motorizada, los cinco indicadores LED (incluido el parpadeo amarillo ante fallo aislado del DHT22), la pantalla LCD 20×4, las frecuencias de alarma y los efectos ambientales responden exclusivamente a los estados confirmados por el ESP32.

## Protocolo MQTT Integrado

- **Broker WebSocket Seguro:** `wss://broker.emqx.io:8084/mqtt`
- **Canal de recepción (JSON):** `racksentinel/grupo6/482102637690034177/estado`
- **Canal de control (Texto plano):** `racksentinel/grupo6/482102637690034177/control-ba22b02bfc`
  - Trama remota: `R,temperatura,humedad,gas,vigilancia,movimiento,fallo,ack`
  - Retorno a modo local de Wokwi: `L`
  - Publicación con `QoS 0`, `retain: false` y sin encolado durante desconexiones (`queueQoSZero: false`).
  - Detección automática de datos desactualizados tras `6.5 s` sin mensajes, silenciando sonido y deteniendo efectos activos.

## Estructura del Proyecto

```text
├── index.html                 # Maquetación principal y escena vectorial SVG 2D de la sala
├── css/
│   ├── styles.css             # Diseño visual, paneles, controles, LCD 20×4 y responsive
│   └── animations.css         # Animaciones de compuerta, puerta, LEDs, figura 2D y llamas
├── javascript/
│   ├── mqtt.js                # Cliente MQTT.js, validación JSON, watchdog y latido remoto
│   ├── simulation.js          # Motor gráfico 2D, partículas en Canvas, LCD, LEDs y Web Audio
│   └── interface.js           # Controles interactivos, 9 escenarios, gráficos e historial
├── assets/
│   └── favicon.svg            # Ícono vectorial del proyecto
└── README.md                  # Documentación técnica
```

## Escenarios Preestablecidos para Sustentación

| Tecla | Escenario | Entradas enviadas |
| :---: | :--- | :--- |
| `1` | Funcionamiento normal | `25 °C`, `50 %`, `3000 ADC`, sin movimiento ni fallo |
| `2` | Sobrecalentamiento | `40 °C`, `50 %`, `3000 ADC` |
| `3` | Humedad elevada | `25 °C`, `85 %`, `3000 ADC` |
| `4` | Presencia de gases | `25 °C`, `50 %`, `4095 ADC` |
| `5` | Incendio ilustrativo | `65 °C`, `50 %`, `4095 ADC` + efecto didáctico de fuego y humo |
| `6` | Movimiento bajo vigilancia | Vigilancia activa + ingreso de persona a la sala |
| `7` | Fallo del sensor | Simulación de fallo de lectura en DHT22 |
| `8` | Emergencia simultánea | `55 °C`, `85 %`, `4095 ADC`, vigilancia activa + movimiento |
| `9` | Recuperación | `25 °C`, `50 %`, `3000 ADC`, sin movimiento ni fallo |

### Atajos adicionales para exposición

- `K`: Enviar reconocimiento de alerta (`ACK`) cuando el Modo Web está activo.
- `P`: Ocultar o mostrar el panel lateral para dar protagonismo completo a la sala 2D.
- `F`: Alternar modo de pantalla completa para proyector.
- `M`: Activar o silenciar el sintetizador continuo Web Audio API.
- `L`: Abrir o cerrar la leyenda técnica de LEDs y prioridades.
- `Esc`: Cerrar ficha de inspección o ventana modal.

## Nota de Seguridad Académica

Esta aplicación emplea el broker público `broker.emqx.io` exclusivamente con fines demostrativos y académicos. No almacena ni transmite credenciales ni telemetría de infraestructura real.
