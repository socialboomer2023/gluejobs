import type { Pose } from './beats';

const Arm = ({ side }: { side: 'left' | 'right' }) => (
  <g className={`arm ${side}`} transform={side === 'right' ? 'matrix(-1 0 0 1 480 0)' : undefined}>
    <g className="upper-arm">
      <path d="M196 118 L178 158" stroke="#eef1ea" strokeWidth="23" strokeLinecap="round" />
      <g className="forearm">
        <path d="M178 158 L205 174" stroke="#eef1ea" strokeWidth="18" strokeLinecap="round" />
        <path d="M202 172 L207 175" stroke="#c9a24d" strokeWidth="18" />
        <path d="M210 177 L218 181" stroke="#b9794f" strokeWidth="12" strokeLinecap="round" />
        <path d="M216 176 L228 180 M217 181 L230 185 M216 186 L227 190 M211 174 L217 168" stroke="#b9794f" strokeWidth="5" strokeLinecap="round" />
      </g>
    </g>
  </g>
);
const Back = ({ x, className }: { x: number; className?: string }) => <g className={className}><rect x={x} y="176" width="26" height="17" rx="2.5" fill="#fff" /><rect x={x + 2} y="178" width="22" height="13" rx="1.5" fill="#8a2f45" /><path d={`M${x + 4} 184.5h18`} stroke="#e0bc66" strokeWidth="1.5" strokeDasharray="2 2" /></g>;

/** The dealer behind the table, with shoe and chip tray. Drawn for this site; nobody real. All that it says is also there in words. `presenter`: without the cards, with a microphone, for a show. */
export const DealerFigure = ({ pose, presenter = false }: { pose: Pose; presenter?: boolean }) => (
  <svg className={`dealer-figure pose-${pose}`} viewBox="0 0 480 214" aria-hidden="true" focusable="false" data-testid="dealer-figure" data-pose={pose} fill="none">
    <path d="M60 170 Q240 -70 420 170" fill="#0000001f" />
    <g className="dealer-body">
      <path d="M205 62 Q196 14 240 12 Q284 14 275 62 Q276 84 262 88 H218 Q204 84 205 62Z" fill="#2a1d1a" />
      <circle cx="240" cy="13" r="12" fill="#2a1d1a" /><path d="M230 18 Q240 24 250 18" stroke="#c9a24d" strokeWidth="3" />
      <path d="M229 78 H251 V100 Q240 110 229 100Z" fill="#a4683f" />
      <path d="M186 188 V126 Q188 106 212 101 L240 112 L268 101 Q292 106 294 126 V188Z" fill="#eef1ea" />
      <path d="M200 188 V108 L212 102 L240 146 L268 102 L280 108 V188Z" fill={presenter ? '#5b2a86' : '#6d1f36'} />
      <path d="M212 102 L240 146 L268 102" stroke="#c9a24d" strokeWidth="2.5" />
      <path d="M240 108 L225 100 V117Z M240 108 L255 100 V117Z" fill="#1c1f1e" /><circle cx="240" cy="108.5" r="3.5" fill="#c9a24d" />
      <g fill="#c9a24d"><circle cx="240" cy="154" r="2" /><circle cx="240" cy="165" r="2" /></g>
      <g className="dealer-head">
        <ellipse cx="240" cy="59" rx="26" ry="30" fill="#b9794f" />
        <path d="M214 58 Q212 28 240 27 Q268 28 266 58 Q262 40 246 38 Q226 42 214 58Z" fill="#2a1d1a" />
        <path d="M224 50 Q229 46.5 234 49.5 M246 49.5 Q251 46.5 256 50" stroke="#2a1d1a" strokeWidth="2.2" strokeLinecap="round" />
        <g className="dealer-eyes" fill="#22140f"><ellipse cx="229.5" cy="57" rx="2.7" ry="3.4" /><ellipse cx="250.5" cy="57" rx="2.7" ry="3.4" /></g>
        <path d="M240 58 Q237 66 241 67" stroke="#8d5633" strokeWidth="1.8" strokeLinecap="round" />
        <path className="dealer-mouth" d="M231 74 Q240 81 249 74" stroke="#7c2f2c" strokeWidth="2.6" strokeLinecap="round" />
        {presenter && <path d="M214 60 Q214 80 231 80" stroke="#1c1f1e" strokeWidth="2.4" strokeLinecap="round" />}{presenter && <circle cx="232" cy="80" r="3" fill="#1c1f1e" />}
        <circle cx="213.5" cy="66" r="2.3" fill="#e0bc66" /><circle cx="266.5" cy="66" r="2.3" fill="#e0bc66" />
      </g>
    </g>
    <path d="M8 214 Q20 172 90 168 H390 Q460 172 472 214Z" fill="#5a3420" /><path d="M20 214 Q32 180 94 176 H386 Q448 180 460 214Z" fill={presenter ? '#3b1f5c' : '#14593f'} />
    <g className="tray" data-place="tray"><rect x="96" y="181" width="72" height="22" rx="5" fill="#2b1a10" />
      {['#a12a22', '#14663f', '#4b5a66', '#23272a'].map((c, i) => <g key={c}><rect x={101 + i * 16} y="184" width="13" height="16" rx="3" fill={c} /><path d={`M${103 + i * 16} 188h9M${103 + i * 16} 192h9M${103 + i * 16} 196h9`} stroke="#ffffff90" strokeWidth="1.2" /></g>)}
    </g>
    {!presenter && <g className="shoe" data-place="shoe"><path d="M322 202 L330 172 H384 L390 202Z" fill="#1c1f1e" /><path d="M322 202 L330 172 H345 L339 202Z" fill="#33403a" /><rect x="315" y="190" width="20" height="12" rx="2" fill="#fff" /><rect x="317" y="192" width="16" height="8" rx="1" fill="#8a2f45" /><path d="M350 180h28M349 186h30" stroke="#c9a24d" strokeWidth="1.5" /></g>}
    <Arm side="left" /><Arm side="right" />
    {!presenter && <g className="deck"><Back x={214} className="packet one" /><Back x={240} className="packet two" />{[0, 1, 2, 3, 4].map((i) => <Back key={i} x={227} className={`riffle r${i}`} />)}</g>}
  </svg>
);
