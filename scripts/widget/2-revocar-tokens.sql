-- Revocar TODOS los tokens del widget: el widget deja de poder leer el resumen al instante (error
-- 401). No toca los tokens de tus Snipers ni ningun lote. Para volver a usarlo, 1-crear-token.sql.
--
-- Uso: pegar en el SQL Editor de Supabase y pulsar Run. Muestra los que revoco.

update public.tokens_widget set revocado = true
 where not revocado
returning nombre, prefijo || '…' as empieza_por, creado_en, ultimo_uso;
