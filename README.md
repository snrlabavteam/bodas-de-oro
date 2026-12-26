# La Cabina del Balcón — Bodas de Oro (100% Local)

Cabina interactiva de recortes animados para celebrar las Bodas de Oro con temática **Caribe + Dorado + Carnaval + Balcón de la Casa Rosada**.

## Características principales

- **Disparo con el gesto de la "V"**: Detecta dedo índice y mayor en "V" usando MediaPipe `GestureRecognizer` local + validación geométrica de mano, con guía visual ilustrada y anillo de confirmación para evitar disparos accidentales.
- **Conserva carteles, cotillón y accesorios**: Usa el modelo local **RMBG-1.4** (ONNX cuantizado en `public/models/briaai/RMBG-1.4/` + runtime WASM en `public/ort/`) sin enviar imágenes a internet, manteniendo MediaPipe como modo alternativo rápido.
- **Escenario en PixiJS v8**: Fachada festiva de la Casa Rosada, Sol de Mayo dorado animado, palmeras caribeñas, guirnaldas de carnaval, **Balcón Central para los Protagonistas** y pista de baile hasta 24 personajes con reflector y lluvia de papelitos al ingresar.
- **Modo 1 Pantalla y 2 Pantallas**:
  - **1 Pantalla**: Cabina + Escenario lado a lado.
  - **2 Pantallas**: Cabina grande en la MacBook para los invitados y ventana dedicada `?view=stage` para arrastrar al proyector o TV a pantalla completa (`F`), sincronizada en vivo vía `BroadcastChannel` + `IndexedDB`.

## Ejecutar localmente

```bash
npm install
npm run dev
```

Abrir `http://localhost:5173` para la cabina principal (y `http://localhost:5173/?view=stage` o el botón **Abrir Escenario en TV / Proyector** para la segunda pantalla).
