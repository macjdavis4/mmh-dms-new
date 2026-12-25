/** Full-colour side view of a counterbalance forklift (original artwork, no
 * brand names). Shown for units that don't have a photo yet. */
export function ForkliftIllustration({ className }: { className?: string }) {
  const body = "#F5B400";
  const bodyShade = "#D69A00";
  // Steel and tyres lighten in dark mode so they don't vanish into the background.
  const steel = "fill-[#1E2733] dark:fill-[#8C98A8]";
  const steelLight = "fill-[#3A4656] dark:fill-[#B4BECB]";
  const steelStroke = "stroke-[#1E2733] dark:stroke-[#8C98A8]";
  const steelLightStroke = "stroke-[#3A4656] dark:stroke-[#B4BECB]";
  const tire = "fill-[#14191F] dark:fill-[#0B0F14] dark:stroke-[#8C98A8]";
  const hub = "#9AA5B4";
  return (
    <svg viewBox="0 0 480 320" className={className} aria-hidden="true">
      {/* ground shadow */}
      <ellipse cx="250" cy="294" rx="215" ry="9" fill="#000" opacity="0.12" />

      {/* forks */}
      <path d="M30 268h124v8H38a8 8 0 0 1-8-8z" className={steel} />
      <rect x="146" y="176" width="10" height="100" rx="2" className={steel} />
      {/* carriage and load backrest */}
      <rect x="152" y="150" width="16" height="122" rx="3" className={steelLight} />
      <path d="M150 112h8v40h-8zM150 112h22v6h-22z" className={steelLight} />
      {/* mast: outer and inner channels */}
      <rect x="166" y="34" width="14" height="240" rx="3" className={steel} />
      <rect x="182" y="46" width="12" height="228" rx="3" className={steelLight} />
      <rect x="166" y="96" width="28" height="7" className={steel} />
      <rect x="166" y="190" width="28" height="7" className={steel} />
      {/* lift chain */}
      <path d="M174 40v150" stroke="#6B7686" strokeWidth="3" strokeDasharray="4 3" />

      {/* overhead guard */}
      <path d="M222 200 246 72h146l4 82" fill="none" className={steelStroke} strokeWidth="9" strokeLinejoin="round" strokeLinecap="round" />
      <path d="M252 84h134M256 96h128" className={steelLightStroke} strokeWidth="4" strokeLinecap="round" />

      {/* body */}
      <path
        d="M196 272v-64c0-8 6-14 14-14h96l26-42c3-5 8-8 14-8h56c26 0 44 18 46 42l6 70c1 9-6 16-15 16z"
        fill={body}
      />
      {/* counterweight */}
      <path d="M398 144c26 0 44 18 46 42l6 70c1 9-6 16-15 16h-31l-12-128z" fill={bodyShade} />
      {/* rear light */}
      <rect x="436" y="176" width="9" height="20" rx="3" fill="#C9372C" />
      {/* operator step */}
      <path d="M210 236h116v14H210z" className={steel} />
      <path d="M214 241h108" className={steelLightStroke} strokeWidth="2" />
      {/* body stripe */}
      <path d="M330 214h60" className={steelStroke} strokeWidth="6" strokeLinecap="round" opacity="0.85" />

      {/* seat */}
      <path d="M336 150h42c5 0 8 4 7 9l-2 8h-49z" className={steel} />
      <path d="M362 102h10c7 0 11 6 10 12l-6 40h-22l2-40c1-7 2-12 6-12z" className={steel} />
      {/* steering column and wheel */}
      <path d="M290 194 274 138" className={steelStroke} strokeWidth="7" strokeLinecap="round" />
      <ellipse cx="276" cy="132" rx="17" ry="5" transform="rotate(-20 276 132)" fill="none" className={steelStroke} strokeWidth="5" />
      {/* LPG cylinder */}
      <rect x="394" y="112" width="56" height="30" rx="15" fill="#D5DCE4" />
      <rect x="394" y="112" width="56" height="30" rx="15" fill="none" stroke="#8A97A8" strokeWidth="3" />
      <rect x="444" y="121" width="10" height="12" rx="2" fill="#8A97A8" />

      {/* wheels */}
      <circle cx="246" cy="262" r="33" className={tire} strokeWidth="2" />
      <circle cx="246" cy="262" r="15" fill={hub} />
      <circle cx="246" cy="262" r="5" className={steel} />
      <circle cx="404" cy="266" r="27" className={tire} strokeWidth="2" />
      <circle cx="404" cy="266" r="12" fill={hub} />
      <circle cx="404" cy="266" r="4" className={steel} />
    </svg>
  );
}
