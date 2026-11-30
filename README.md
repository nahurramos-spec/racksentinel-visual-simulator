# RackSentinel — Simulador Web 2D Interactivo

Simulador visual minimalista 2D de una sala de servidores conectado en tiempo real con un **ESP32 en Wokwi** mediante MQTT.

- **Simulador desplegado (GitHub Pages):** [https://nahurramos-spec.github.io/racksentinel-visual-simulator/](https://nahurramos-spec.github.io/racksentinel-visual-simulator/)
- **Repositorio:** [https://github.com/nahurramos-spec/racksentinel-visual-simulator](https://github.com/nahurramos-spec/racksentinel-visual-simulator)
- **Proyecto original en Wokwi:** [https://wokwi.com/projects/482102637690034177](https://wokwi.com/projects/482102637690034177)

## Diseño e Interacción

La interfaz se divide en tres elementos limpios y libres de distracciones:

1. **Barra superior compacta:** Identidad de RackSentinel, indicador de conexión en vivo, estado prioritario confirmado por el ESP32, pantalla completa y acceso directo a Wokwi.
2. **Escenario 2D protagonista (~80 %):** Sala de servidores interactiva en SVG + Canvas con animaciones ambientales progresivas (ondas de calor, condensación, sequedad, humo/gases, escenario ilustrativo de incendio, apertura de puerta e ingreso de persona, compuerta motorizada con flujo de aire, pantalla LCD 20×4 e indicadores LED).
3. **Panel lateral de controles (~20 %):** Selector compacto de modo (`Wokwi` / `Web`), selector rápido de escenarios, deslizadores de temperatura, humedad y gases, interruptores de vigilancia, movimiento, fallo `DHT22` e incendio ilustrativo, y botones `ACK` / `Reset`.

Las alarmas acústicas se reproducen exclusivamente desde el buzzer de Wokwi; la interfaz web se dedica únicamente a la representación gráfica e interacción bidireccional MQTT.
