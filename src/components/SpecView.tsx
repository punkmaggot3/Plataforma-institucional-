export function SpecView() {
  return (
    <div className="max-w-4xl space-y-8">
      <div className="border-b border-slate-200 pb-5">
        <p className="text-xs text-slate-500">
          Decreto 1290 de 2009 · Sistema Institucional de Evaluación de Estudiantes (SIEE)
        </p>
        <h1 className="mt-1 font-display text-2xl font-semibold text-slate-900">
          Especificación funcional, técnica y fórmulas de cálculo
        </h1>
      </div>

      <section className="space-y-3 rounded-lg border border-slate-200 bg-white p-6">
        <h2 className="font-display text-lg font-semibold text-slate-900">
          01. Fórmulas matemáticas y ejemplo numérico
        </h2>
        <div className="space-y-2 text-sm text-slate-700">
          <p>
            <strong>Nota Procedimental (70%):</strong>{' '}
            <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs">
              P = Σ(nᵢ · wᵢ) / Σ(wᵢ)
            </code>{' '}
            — Ejemplo: Taller 4.5 (30%), Evaluación 3.8 (45%), Quiz 4.2 (25%) ⇒{' '}
            <strong className="font-mono">(135 + 171 + 105) / 100 = 4.11 → 4.1</strong>.
          </p>
          <p>
            <strong>Heteroevaluación:</strong>{' '}
            <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs">
              H = max(piso, min(maxEscala, 5.0 - Σdₑ))
            </code>{' '}
            — Ejemplo: inicia en 5.0; llegada tarde (-0.15) + celular (-0.30) + llamado (-0.25) ⇒{' '}
            <strong className="font-mono">5.0 - 0.70 = 4.3</strong>.
          </p>
          <p>
            <strong>Coevaluación (con semáforo ambiental):</strong>{' '}
            <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs">
              C = clamp(C_base + promedio(Δ_ambiental))
            </code>{' '}
            — Ejemplo: base 4.0 con un registro Verde (0.0) y uno Amarillo (-0.2) ⇒ promedio ambiental -0.1 ⇒{' '}
            <strong className="font-mono">C = 3.9</strong>.
          </p>
          <p>
            <strong>Autoevaluación Ajustada:</strong> en modo <em>CAP_BY_HETERO</em>:{' '}
            <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs">
              A_adj = min(A_raw, H)
            </code>
            . Ejemplo: si el estudiante se califica 5.0 y su heteroevaluación es 4.3 ⇒{' '}
            <strong className="font-mono">A_adj = 4.3</strong>. (También configurable como promedio ponderado α·A + (1−α)·H).
          </p>
          <p>
            <strong>Nota Actitudinal (30%):</strong>{' '}
            <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs">
              Act = (wA·A_adj + wH·H + wC·C) / (wA + wH + wC)
            </code>{' '}
            — Con pesos iguales: <strong className="font-mono">(4.3 + 4.3 + 3.9) / 3 = 4.17 → 4.2</strong>.
          </p>
          <p>
            <strong>Nota Definitiva del Periodo:</strong>{' '}
            <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs">
              D = (70·P + 30·Act) / 100
            </code>{' '}
            — Ejemplo: <strong className="font-mono">0.7·4.1 + 0.3·4.2 = 4.13 → 4.1 (Desempeño Alto)</strong>.
          </p>
        </div>
      </section>

      <section className="space-y-3 rounded-lg border border-slate-200 bg-white p-6">
        <h2 className="font-display text-lg font-semibold text-slate-900">
          02. Reglas de traslado y promoción
        </h2>
        <p className="text-sm text-slate-700">
          Al trasladar un estudiante (ej. <strong>703 → 704</strong>), la matrícula anterior pasa a estado{' '}
          <code className="font-mono text-xs">TRASLADADA</code> y se crea una nueva matrícula activa en el curso destino. El sistema
          calcula el promedio procedimental de cada asignatura en el curso origen, lo homologa sobre las actividades equivalentes del
          curso destino y guarda una instantánea JSON inmutable con las notas originales, conceptos y responsable en{' '}
          <code className="font-mono text-xs">transfers</code> y <code className="font-mono text-xs">audit_logs</code>.
        </p>
        <p className="text-sm text-slate-700">
          En la <strong>promoción de grado</strong> (ej. <strong>703 → 803</strong>), la matrícula cambia a{' '}
          <code className="font-mono text-xs">PROMOVIDA</code>, conservando íntegro todo el historial del grado anterior sin sobrescribir
          notas del nuevo grado.
        </p>
      </section>

      <section className="space-y-3 rounded-lg border border-slate-200 bg-white p-6">
        <h2 className="font-display text-lg font-semibold text-slate-900">
          03. Módulos, historias de usuario y criterios de aceptación
        </h2>
        <div className="divide-y divide-slate-100 text-sm text-slate-700">
          {[
            ['1. Gestión académica CRUD', 'Como administrador gestiono instituciones, sedes, grados, cursos, periodos (3/año), materias, docentes, estudiantes, matrículas y asignaciones con borrado lógico y auditoría.'],
            ['2. Modelos SIEE parametrizables', 'Como administrador configuro escala (1.0–5.0), umbral, redondeo, pesos 70/30, piso de heteroevaluación y deltas del semáforo por grado o curso.'],
            ['3. Procedimental con historial', 'Como docente creo actividades ponderadas y ajusto notas dejando valor anterior, valor nuevo, motivo, usuario y fecha inmutables.'],
            ['4. Heteroevaluación', 'Como docente aplico causales predefinidas o personalizadas desde 5.0 hasta un piso mínimo configurable, o ajustes manuales justificados.'],
            ['5. Coevaluación grupal', 'Como docente evalúo orden inicial/final y disciplina del salón, integrando automáticamente el impacto del semáforo ambiental.'],
            ['6. Autoevaluación única por periodo', 'Como estudiante visualizo mis llamados con fechas y presento mi autoevaluación una sola vez por periodo cuando el docente la habilita.'],
            ['7. Semáforo ambiental', 'Como docente registro verde, amarillo o rojo con etiqueta textual e impacto explícito sobre la coevaluación del curso.'],
            ['8. Quiz en vivo tipo Kahoot', 'Como docente abro sala con código en tiempo real vía WebSocket, visualizo ranking y exporto resultados a la planilla procedimental.'],
            ['9. Banco DBA y diagnósticos', 'Como docente administro preguntas alineadas a DBA MEN, importo/exporto por CSV y analizo debilidades por competencia y curso.'],
            ['10. Bitácora inmutable', 'Todo cambio de nota, causal, traslado o parámetro queda guardado con trazabilidad completa y consulta filtrable.'],
          ].map(([title, desc]) => (
            <div key={title} className="py-2.5">
              <div className="font-semibold text-slate-900">{title}</div>
              <div className="text-xs text-slate-600">{desc}</div>
            </div>
          ))}
        </div>
      </section>

      <section className="space-y-2 rounded-lg border border-slate-200 bg-white p-6 text-sm text-slate-700">
        <h2 className="font-display text-lg font-semibold text-slate-900">
          04. Supuestos declarados y puntos para validación institucional
        </h2>
        <ul className="list-disc space-y-1 pl-5 text-xs text-slate-600">
          <li>Se usa PostgreSQL (Cloud SQL) con Drizzle ORM para integridad referencial y restricciones únicas (una autoevaluación por periodo, una respuesta por pregunta en quiz en vivo).</li>
          <li>La escala por defecto es 1.0 a 5.0 con aprobación desde 3.0 y tres periodos académicos anuales equivalentes (33.33%, 33.33%, 33.34%).</li>
          <li>El impacto del semáforo ambiental sobre coevaluación se promedia entre los registros del periodo para evitar castigos desproporcionados en cursos con más observaciones.</li>
          <li>Pendiente de validación con Consejo Académico: definición institucional definitiva del modo de ajuste de autoevaluación (tope por heteroevaluación vs. promedio ponderado) y política de redondeo en 2.95.</li>
        </ul>
      </section>
    </div>
  );
}
