# Control de Entradas - Concierto (Web Admin)

Web administrativa que replica el Excel `Control_Entradas_Concierto_4000-v13.xlsx` (sin modificar el archivo original).

## Qué incluye (igual al Excel)

- **Resumen_Control**
  - Parámetros del evento (Localidad, Precio, Rango oficial, notas).
  - Resumen general de inventario, acceso y recaudación (mismas fórmulas).
  - Tabla de puntos de venta/promotores con cálculo automático de:
    - Rango (acumulado por cantidad asignada)
    - Talonarios (x50)
    - Boletos en base / Vendidos / Pendientes-Bodega / Anulados
    - Monto vendido y Valor asignado
  - Fila TOTAL con validación `OK (4,000)` / `REVISAR`.
- **Base_Maestra** (4,000 folios)
  - Columnas: Folio, Localidad, Precio_Unitario, Token_QR, Lote_PuntoVenta, Estado_Venta, Estado_Acceso, Hora_Escaneo, Dispositivo_Puerta.
  - Filtros por punto/lote, estado de venta, estado de acceso y búsqueda por folio/token.
  - Edición de estados y datos de escaneo.
  - Control rápido de puerta: buscar folio/token y marcar "Ingresado".
- **Catalogo_PuntosVenta**
  - Lista vinculada (generada) desde los puntos de Resumen_Control.

## Reglas replicadas del Excel

- Estados de venta: `En_Bodega, Asignado, Vendido, Anulado`
- Estados de acceso: `Pendiente, Ingresado`
- Rango calculado en cascada según cantidad asignada por punto.
- Al cambiar cantidades/nombres de puntos, se recalculan rangos y se reasigna el lote en Base_Maestra.
- Los boletos marcados como `Vendido` o `Anulado` se preservan al recalcular asignación.
- Resumen general:
  - Pendientes Ingreso = Vendidos - Ingresados
  - Recaudación Real = Vendidos * Precio
  - Aforo Potencial = (Emitidos - Anulados) * Precio

## Datos iniciales

La app carga los datos iniciales desde `src/data/seed.json`, generado a partir del Excel original:
- 4000 boletos (`GEN-0001` a `GEN-4000`)
- Distribución y puntos actuales del archivo
- Tokens QR del archivo

## Requisitos

- Node.js 18+ (probado con Node 24)

## Cómo ejecutar (Windows)

En PowerShell, si `npm` está bloqueado por política de scripts, usa `npm.cmd`:

```powershell
cd C:\Users\ELOHIM\concert-admin
npm.cmd install
npm.cmd run dev
```

Luego abre la URL que muestra Vite (normalmente `http://localhost:5173`).

## Persistencia y respaldos

- Los cambios se guardan automáticamente en `localStorage` del navegador.
- Botones disponibles:
  - **Exportar respaldo (JSON)**: descarga un respaldo completo (config + puntos + boletos).
  - **Importar respaldo**: restaura un respaldo JSON.
  - **Restaurar Excel original**: vuelve a cargar el seed original.
  - **Exportar resumen CSV / Exportar Base CSV**: exporta tablas para revisión.

## Nota importante

Esta versión está pensada para uso local/administrativo y replica la lógica del Excel. Para uso multiusuario en red (varias personas al mismo tiempo), el siguiente paso recomendado es conectar la misma lógica a una base de datos (por ejemplo Supabase/PostgreSQL) y agregar usuarios por rol.
