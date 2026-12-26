export function VictoryHandIllustration({ active = false, progress = 0, compact = false }) {
  const pct = Math.max(0, Math.min(1, progress))
  const circumference = 2 * Math.PI * 54
  const dashOffset = circumference * (1 - pct)

  return (
    <div className={`v-illustration ${active ? 'is-active' : ''} ${compact ? 'is-compact' : ''}`}>
      <svg viewBox="0 0 140 155" role="img" aria-label="Ilustración de mano haciendo la V con dedo índice y mayor">
        <defs>
          <radialGradient id="vGlow" cx="50%" cy="46%" r="50%">
            <stop offset="0%" stopColor="#ffe57f" stopOpacity={active ? '0.95' : '0.45'} />
            <stop offset="65%" stopColor="#f4b428" stopOpacity={active ? '0.45' : '0.15'} />
            <stop offset="100%" stopColor="#f4b428" stopOpacity="0" />
          </radialGradient>
          <linearGradient id="handSkin" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#ffe0b5" />
            <stop offset="100%" stopColor="#f0b67f" />
          </linearGradient>
        </defs>

        {/* Resplandor de fondo */}
        <circle cx="70" cy="76" r="62" fill="url(#vGlow)" />

        {/* Anillo circular de confirmación de gesto */}
        <circle
          cx="70"
          cy="76"
          r="54"
          fill="rgba(16, 36, 58, 0.72)"
          stroke="rgba(255, 226, 132, 0.35)"
          strokeWidth="4"
        />
        {pct > 0 && (
          <circle
            cx="70"
            cy="76"
            r="54"
            fill="none"
            stroke="#ffd54f"
            strokeWidth="6"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
            transform="rotate(-90 70 76)"
          />
        )}

        {/* Destellos dorados arriba de la V */}
        <g className="v-rays" stroke="#ffe074" strokeWidth="3" strokeLinecap="round">
          <line x1="70" y1="10" x2="70" y2="20" />
          <line x1="40" y1="16" x2="46" y2="25" />
          <line x1="100" y1="16" x2="94" y2="25" />
          <line x1="23" y1="36" x2="31" y2="41" />
          <line x1="117" y1="36" x2="109" y2="41" />
        </g>

        {/* Letra V sutil de guía detrás de los dedos */}
        <path
          d="M47 30 L70 84 L93 30"
          fill="none"
          stroke={active ? '#ffe074' : 'rgba(255, 224, 116, 0.45)'}
          strokeWidth="12"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* Mano estilizada haciendo la V (índice y medio arriba, anular/meñique/pulgar cerrados) */}
        <g stroke="#1b263b" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round">
          {/* Dedo índice (izquierda de la V) */}
          <path
            d="M64 84 L46 34 C44 27 53 23 57 30 L71 78 Z"
            fill="url(#handSkin)"
          />
          {/* Dedo medio/mayor (derecha de la V) */}
          <path
            d="M70 78 L84 29 C87 22 97 26 94 34 L78 85 Z"
            fill="url(#handSkin)"
          />

          {/* Palma base */}
          <path
            d="M45 86 C42 106 48 124 69 125 C90 126 98 110 96 89 C95 81 86 78 70 78 C56 78 47 80 45 86 Z"
            fill="url(#handSkin)"
          />

          {/* Dedo anular doblado */}
          <rect x="73" y="79" width="13" height="22" rx="6.5" transform="rotate(8 79 90)" fill="#eab079" />
          {/* Dedo meñique doblado */}
          <rect x="85" y="84" width="12" height="20" rx="6" transform="rotate(12 91 94)" fill="#e4a66e" />

          {/* Pulgar cruzando sobre los dedos doblados */}
          <path
            d="M45 93 C49 83 65 82 79 88 C85 91 84 100 76 100 C65 100 55 101 47 104 Z"
            fill="url(#handSkin)"
          />

          {/* Puño/pulsera festiva dorada y celeste */}
          <path d="M51 123 L89 123 L92 136 L48 136 Z" fill="#6ec6ff" />
          <line x1="50" y1="129" x2="90" y2="129" stroke="#ffd54f" strokeWidth="4" />
        </g>

        {/* Etiqueta inferior clara */}
        <rect x="24" y="135" width="92" height="17" rx="8.5" fill="#ffd54f" />
        <text
          x="70"
          y="147"
          textAnchor="middle"
          fontSize="10"
          fontWeight="900"
          fill="#132238"
          fontFamily="system-ui, -apple-system, sans-serif"
          letterSpacing="0.06em"
        >
          GESTO &quot;V&quot;
        </text>
      </svg>
    </div>
  )
}

export default function VictoryGuide({ gestureActive, holdProgress, isCapturing, onManualTrigger, canTrigger }) {
  return (
    <div className={`victory-guide ${gestureActive ? 'detected' : ''}`}>
      <VictoryHandIllustration active={gestureActive} progress={holdProgress} />

      <div className="victory-copy">
        <div className="victory-badge">¿CÓMO SACARSE LA FOTO?</div>
        <h2>Hacé la &ldquo;V&rdquo; con los dedos índice y mayor</h2>
        <ol className="victory-steps">
          <li>
            <strong>1. Agarrá tu cartel o cotillón</strong> y ponete frente a la cámara.
          </li>
          <li>
            <strong>2. Mostrá la mano en &ldquo;V&rdquo;</strong> un instante para disparar sin tocar nada.
          </li>
          <li>
            <strong>3. ¡Tirate 3 poses!</strong> Vas a salir bailando frente al balcón.
          </li>
        </ol>

        <div className="victory-live-row">
          <span className={`gesture-pill ${gestureActive ? 'on' : ''}`}>
            <span className="dot-indicator" />
            {isCapturing
              ? '¡Posando! Preparate para cada foto…'
              : gestureActive
                ? '¡V detectada! Mantenela medio segundo…'
                : 'Esperando tu mano en "V" frente a cámara'}
          </span>

          <button
            type="button"
            className="manual-btn"
            onClick={onManualTrigger}
            disabled={!canTrigger || isCapturing}
          >
            O disparar con botón
          </button>
        </div>
      </div>
    </div>
  )
}
