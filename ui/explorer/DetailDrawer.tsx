import type { ExplanationMode, SelectedItem } from './types.js';

interface DetailDrawerProps {
  item: SelectedItem;
  explanationMode: ExplanationMode;
  onClose: () => void;
  onFocusNeighborhood?: (nodeId: string) => void;
}

export function DetailDrawer({
  item,
  explanationMode,
  onClose,
  onFocusNeighborhood,
}: DetailDrawerProps) {
  const explanation =
    explanationMode === 'business'
      ? item.businessText || item.responsibility
      : item.technicalText || item.responsibility;

  return (
    <aside className="drawer" aria-label="Detalhes do componente">
      <div className="drawer-header">
        <div>
          <span className={`pill pill-${item.evidenceLevel}`}>{item.evidenceLevel}</span>
          <h2 style={{ marginTop: 6 }}>{item.title}</h2>
          <div className="mono" style={{ color: '#526277' }}>
            {item.subtitle}
          </div>
        </div>
        <button type="button" className="btn" onClick={onClose} aria-label="Fechar painel">
          Fechar
        </button>
      </div>

      <section className="drawer-section">
        <h3>{explanationMode === 'business' ? 'Explicação de negócio' : 'Explicação técnica'}</h3>
        <p>{explanation}</p>
      </section>

      <section className="drawer-section">
        <h3>Responsabilidade</h3>
        <p>{item.responsibility}</p>
      </section>

      {item.reason && (
        <section className="drawer-section">
          <h3>Motivo da conexão</h3>
          <p>{item.reason}</p>
        </section>
      )}

      {item.liveStatus && (
        <section className="drawer-section">
          <h3>Estado no worktree</h3>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            <span className={`pill pill-${item.liveStatus.impactStatus}`}>
              {item.liveStatus.impactStatus}
            </span>
            <span
              className={`pill pill-${item.liveStatus.qualityStatus === 'none' ? 'neutral' : item.liveStatus.qualityStatus}`}
            >
              Gate: {item.liveStatus.qualityStatus}
            </span>
            {item.liveStatus.inActiveContractScope && (
              <span className="pill pill-live">Escopo do contrato</span>
            )}
          </div>
          {item.liveStatus.evidenceNote && (
            <div className="mono" style={{ marginTop: 6, color: '#526277', fontSize: 11 }}>
              Evidência: {item.liveStatus.evidenceNote}
            </div>
          )}
          {item.kind === 'node' && onFocusNeighborhood && (
            <button
              type="button"
              className="btn"
              style={{ marginTop: 8 }}
              onClick={() => onFocusNeighborhood(item.id)}
            >
              Focar vizinhança
            </button>
          )}
          {item.liveStatus.divergences.length > 0 && (
            <ul className="drawer-list" style={{ marginTop: 8, color: '#b42318' }}>
              {item.liveStatus.divergences.map((d, idx) => (
                <li key={idx}>
                  <strong>{d.code}</strong>: {d.message}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {item.inputs && item.inputs.length > 0 && (
        <section className="drawer-section">
          <h3>Entradas</h3>
          <ul className="drawer-list">
            {item.inputs.map((x, idx) => (
              <li key={idx}>{x}</li>
            ))}
          </ul>
        </section>
      )}

      {item.outputs && item.outputs.length > 0 && (
        <section className="drawer-section">
          <h3>Saídas</h3>
          <ul className="drawer-list">
            {item.outputs.map((x, idx) => (
              <li key={idx}>{x}</li>
            ))}
          </ul>
        </section>
      )}

      {item.businessRules && item.businessRules.length > 0 && (
        <section className="drawer-section">
          <h3>Regras de negócio</h3>
          <ul className="drawer-list">
            {item.businessRules.map((x, idx) => (
              <li key={idx}>{x}</li>
            ))}
          </ul>
        </section>
      )}

      {item.files && item.files.length > 0 && (
        <section className="drawer-section">
          <h3>Arquivos</h3>
          <ul className="drawer-list mono">
            {item.files.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </section>
      )}

      {item.symbols && item.symbols.length > 0 && (
        <section className="drawer-section">
          <h3>Símbolos (AST)</h3>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {item.symbols.slice(0, 24).map((s) => (
              <span key={s} className="pill pill-neutral mono">
                {s}
              </span>
            ))}
          </div>
        </section>
      )}

      {item.tests && item.tests.length > 0 && (
        <section className="drawer-section">
          <h3>Testes relacionados</h3>
          <ul className="drawer-list mono">
            {item.tests.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </section>
      )}

      {item.connectedEdges && item.connectedEdges.length > 0 && (
        <section className="drawer-section">
          <h3>Conexões</h3>
          <ul className="drawer-list">
            {item.connectedEdges.map((c, idx) => (
              <li key={idx}>
                {c.direction === 'out' ? '→' : '←'} <strong>{c.target}</strong> ({c.label} ·{' '}
                {c.level})
              </li>
            ))}
          </ul>
        </section>
      )}

      {item.liveStatus && item.liveStatus.knowledgeLinks.length > 0 && (
        <section className="drawer-section">
          <h3>Decisões no Obsidian</h3>
          <ul className="drawer-list">
            {item.liveStatus.knowledgeLinks.map((k) => (
              <li key={k.path}>
                <strong>{k.title}</strong>{' '}
                <span className={`pill pill-${k.reviewStatus}`}>{k.reviewStatus}</span>
                <div className="mono" style={{ color: '#526277' }}>
                  {k.path}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {item.evidence && item.evidence.length > 0 && (
        <section className="drawer-section">
          <h3>Evidências de origem</h3>
          <ul className="drawer-list mono">
            {item.evidence.map((ev, idx) => (
              <li key={idx}>
                {ev.source}
                {ev.file ? ` · ${ev.file}${ev.line ? `:${ev.line}` : ''}` : ''}
                {ev.digest ? ` · ${ev.digest.slice(0, 10)}…` : ''}
              </li>
            ))}
          </ul>
        </section>
      )}
    </aside>
  );
}
