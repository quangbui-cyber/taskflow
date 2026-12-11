import type { CSSProperties } from "react";

// Trang trí theo mùa, chỉ bằng CSS (xem app/seasonal.css). Vị trí tính theo chỉ
// số nên server và trình duyệt render giống nhau, không cần JS phía client.

export function SeasonalSnow({ count = 22, fullScreen = false }: { count?: number; fullScreen?: boolean }) {
  return (
    <span aria-hidden="true" className="tf-snow">
      {Array.from({ length: count }, (_, index) => {
        const size = 3 + (index % 4) * 1.5;
        const style: Record<string, string> = {
          "--tf-x": `${(index * 41 + 7) % 100}%`,
          "--tf-size": `${size}px`,
          "--tf-delay": `${((index * 0.73) % 7).toFixed(2)}s`,
          "--tf-duration": `${(fullScreen ? 12 : 7) + (index % 5) * 1.4}s`,
          "--tf-drift": `${((index % 7) - 3) * 9}px`,
          "--tf-fall": fullScreen ? `${95 + (index % 3) * 5}vh` : `${220 + (index % 3) * 40}px`,
          "--tf-opacity": `${0.65 + (index % 3) * 0.12}`,
        };
        return <span key={index} className="tf-snowflake" style={style as CSSProperties} />;
      })}
    </span>
  );
}

const LIGHT_COLORS = ["#c8302c", "#d9a441", "#1f5d3a", "#a8d431"];

export function SeasonalLights({ count = 14, className = "" }: { count?: number; className?: string }) {
  return (
    <span aria-hidden="true" className={`tf-lights ${className}`}>
      {Array.from({ length: count }, (_, index) => {
        const style: Record<string, string> = {
          "--tf-light": LIGHT_COLORS[index % LIGHT_COLORS.length],
          "--tf-delay": `${(index % 4) * 0.35}s`,
        };
        return <span key={index} className="tf-light" style={style as CSSProperties} />;
      })}
    </span>
  );
}

export function SantaHat() {
  return (
    <svg className="tf-xmas-hat" viewBox="0 0 24 22" aria-hidden="true">
      <path d="M3 17 C5 8 10 3 17 3 C20 3 21 6 20 9 L19 17 Z" fill="#c8302c" />
      <path d="M17 3 C21 4 23 8 22 12" stroke="#c8302c" strokeWidth="3" fill="none" strokeLinecap="round" />
      <circle cx="22" cy="13" r="2.4" fill="#fff" stroke="#e5e7eb" strokeWidth="0.6" />
      <rect x="1.5" y="15.5" width="19.5" height="5" rx="2.5" fill="#fff" stroke="#e5e7eb" strokeWidth="0.6" />
    </svg>
  );
}

/**
 * Mũ Noel đội lên logo. Chỉ hiện khi <html data-season="christmas">
 * (xem .tf-logo-hat trong app/seasonal.css).
 */
export function LogoHat() {
  return (
    <svg className="tf-logo-hat" viewBox="0 0 64 52" aria-hidden="true">
      {/* Thân mũ cong về bên trái, chóp rủ xuống */}
      <path d="M10 40 C12 22 26 8 44 6 C52 5 58 10 56 18 L54 40 Z" fill="#d23a33" />
      <path d="M30 40 C34 26 44 14 54 14 L54 40 Z" fill="#a8221f" fillOpacity="0.35" />
      <path d="M44 6 C34 6 22 10 14 20 C10 25 7 29 6 33" stroke="#a8221f" strokeWidth="7" fill="none" strokeLinecap="round" />
      <path d="M40 10 C46 12 50 20 50 30" stroke="#fff" strokeOpacity="0.18" strokeWidth="3" fill="none" strokeLinecap="round" />
      {/* Quả bông */}
      <circle cx="6" cy="35" r="5.5" fill="#fff" />
      <circle cx="4.6" cy="33.4" r="1.8" fill="#eef2f6" />
      {/* Viền lông trắng */}
      <rect x="4" y="37" width="56" height="12" rx="6" fill="#fff" />
      <path d="M8 43 h48" stroke="#e5eaf0" strokeWidth="1.2" strokeDasharray="3 4" strokeLinecap="round" />
    </svg>
  );
}

export function ChristmasTree({ className = "tf-christmas-tree" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 120 126" aria-hidden="true" focusable="false">
      <ellipse cx="60" cy="112" rx="54" ry="7" fill="#e8f0e5" />
      <rect x="54" y="94" width="13" height="18" rx="3" fill="#ad754d" />
      <path d="M58 55c-8 17-24 32-38 44-2 2 1 5 5 5 5 0 7-2 9-3 2 4 8 4 12 1 4 3 9 3 13 0 5 3 10 3 14 0 5 3 10 2 12-1 5 3 11 4 15 1 2-1 2-4-1-6C82 83 70 67 62 54c-1-2-3-1-4 1Z" fill="#255f4a" />
      <path d="M58 37c-8 15-20 26-32 37-2 2 1 5 5 5 3 0 6-1 9-3 4 3 8 3 12 0 5 4 10 3 15 0 5 3 10 3 14 0 4 2 8 3 12 1 3-2 1-4-1-6C78 60 70 50 63 37c-1-2-4-2-5 0Z" fill="#3b8060" />
      <path d="M58 19c-6 12-16 23-25 31-3 2 0 5 4 5 3 0 7-2 9-3 4 3 9 3 14 0 4 3 10 3 14 0 4 3 10 4 13 1 2-1 1-3-1-5C76 40 68 29 63 19c-1-2-4-2-5 0Z" fill="#53956d" />
      <path d="M40 50c12-2 24-7 32-15M31 74c19-1 36-8 49-20M27 98c22 0 43-8 60-21" fill="none" stroke="#efc66e" strokeWidth="2" strokeLinecap="round" />
      <path d="m60 3 3 6 6.6.9-4.8 4.7 1.2 6.6-6-3.1-5.9 3.1 1.1-6.6-4.7-4.7 6.6-.9Z" fill="#edbb54" />
      <circle cx="54" cy="39" r="3.4" fill="#cf3f49" />
      <circle cx="70" cy="48" r="2.8" fill="#fae3a0" />
      <circle cx="45" cy="62" r="3" fill="#f2f7ec" />
      <circle cx="64" cy="68" r="3.5" fill="#ca3846" />
      <circle cx="78" cy="64" r="2.5" fill="#fae3a0" />
      <circle cx="43" cy="87" r="3.4" fill="#d74750" />
      <circle cx="63" cy="88" r="2.5" fill="#f2f7ec" />
      <circle cx="82" cy="92" r="3.5" fill="#d74750" />
      <path d="M19 53v7m-3.5-3.5h7m74-11v8m-4-4h8" stroke="#e8b852" strokeWidth="1.7" strokeLinecap="round" />
      <rect x="13" y="100" width="25" height="15" rx="2.5" fill="#bf3344" />
      <rect x="11" y="98" width="29" height="5" rx="1.5" fill="#d94e58" />
      <path d="M25 115V98c-8 0-9-5-6-5 2 0 4 2 6 5 2-3 4-5 6-5 3 0 2 5-6 5" stroke="#f2c76b" strokeWidth="2" strokeLinejoin="round" fill="none" />
      <rect x="86" y="103" width="20" height="12" rx="2" fill="#df9e44" />
      <rect x="84.5" y="101" width="23" height="4.5" rx="1.5" fill="#edbd5c" />
      <path d="M96 101v14" stroke="#f9efc8" strokeWidth="2" />
    </svg>
  );
}

export function Snowman({ className = "tf-login-snowman" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 120 126" aria-hidden="true" focusable="false">
      {/* Đế tuyết đồng bộ hoàn toàn với cây thông */}
      <ellipse cx="58" cy="113" rx="48" ry="6.5" fill="#e8f0e5" />

      {/* Cành tay gỗ dày mềm (cùng màu thân cây thông #ad754d, không vẽ nét mảnh) */}
      <path
        d="M35 76c-8-3-15-8-21-13-1.6-1.3-3.6.7-2.2 2.2 4 4.2 8.4 7.7 13.4 10.6-3.2.5-6.2.4-8.8-.2-1.8-.4-2.5 2.2-.7 2.8 4.4 1.5 9.8 1.5 14.8.4l4.8 1.9Z"
        fill="#ad754d"
      />
      <path
        d="M79 75c8-4 15-10 20-16 1.3-1.6 3.7.2 2.4 1.9-3.5 4.6-7.4 8.5-11.8 11.7 3.2-.2 6.2-.8 8.8-1.9 1.7-.7 2.8 1.7 1.1 2.6-4.1 2.2-9.2 3.1-14.2 3l-5.6 2.8Z"
        fill="#ad754d"
      />

      {/* Thân dưới — khối bầu ấm, không viền (lineless flat illustration) */}
      <path
        d="M57 62c16.5 0 27 11.5 27 26.5C84 103 73 113 57 113S30 103 30 88.5C30 73.5 40.5 62 57 62Z"
        fill="#f2f6ee"
      />
      {/* Mảng bóng dịu bên trái dưới */}
      <path
        d="M33.5 84c1.2 14.5 12.2 24 27 24 7.8 0 14.6-2.8 19.5-7.4-4.7 7.6-13 12.4-23 12.4-16 0-27-10-27-24.5 0-4.4 1.2-8.5 3.5-12Z"
        fill="#e1ebe0"
      />

      {/* Đầu tròn hơi dẹt kiểu minh họa Bắc Âu */}
      <path
        d="M57 33c11.5 0 19.5 7.8 19.5 18S68.5 68.5 57 68.5 37.5 61 37.5 51 45.5 33 57 33Z"
        fill="#f5f8f2"
      />
      <path
        d="M39.5 50c1.4 9.5 9.2 15.5 19.2 15.5 5.4 0 10.2-1.8 13.8-4.9-3.4 4.9-9.1 7.9-15.5 7.9-11.5 0-19.5-7.5-19.5-17.5 0-2.7.7-5.3 2-7.5Z"
        fill="#e4ede3"
      />

      {/* Khuôn mặt tối giản: mắt xanh thông trầm, má hồng phấn, mũi cà rốt ấm */}
      <circle cx="51" cy="48.5" r="2.2" fill="#255f4a" />
      <circle cx="64.5" cy="48.5" r="2.2" fill="#255f4a" />
      <circle cx="46" cy="53.5" r="3" fill="#eab4b7" fillOpacity="0.65" />
      <circle cx="69" cy="53.5" r="3" fill="#eab4b7" fillOpacity="0.65" />
      <path d="M57.5 49.5c0-.9.8-1.4 1.6-1.2l11.6 3c1.1.3 1.1 1.9 0 2.2l-11.6 2.6c-.8.2-1.6-.4-1.6-1.2Z" fill="#df8e42" />

      {/* 3 cúc áo tròn tối giản */}
      <circle cx="57" cy="80" r="2.7" fill="#255f4a" />
      <circle cx="57" cy="90" r="2.7" fill="#3b8060" />
      <circle cx="57" cy="100" r="2.7" fill="#255f4a" />

      {/* Khăn quàng đỏ trầm + sọc vàng ấm (đồng màu dải ruy-băng cây thông) */}
      <path
        d="M40.5 63.5c10.5 4.2 22.5 4.2 33 0 1.4-.6 2.8.4 2.8 1.9v4.6c0 1.1-.7 2-1.7 2.4-11.2 4.2-24 4.2-35.2 0-1-.4-1.7-1.3-1.7-2.4v-4.6c0-1.5 1.4-2.5 2.8-1.9Z"
        fill="#bf3344"
      />
      <path
        d="M62.5 68.5l8.8-1.5 5.4 17.5c.4 1.3-.4 2.7-1.7 3l-5.6 1.2c-1.3.3-2.6-.5-2.9-1.8Z"
        fill="#d94e58"
      />
      <path d="M67 81.5l7.4-1.6" stroke="#f2c76b" strokeWidth="2.4" strokeLinecap="round" />
      <path d="M44 69.2c8.5 2.3 17.5 2.3 26 0" fill="none" stroke="#f2c76b" strokeWidth="2" strokeLinecap="round" />

      {/* Mũ len đỏ chóp kem đồng bộ bảng màu */}
      <g transform="translate(57 34) rotate(-8)">
        <path d="M-16.5 2C-16 -13-5.5-21.5 6-20c8 1 12.5 8 11.5 22Z" fill="#bf3344" />
        <path d="M-15-5c9.5-3.5 20-3.5 30.5 0v4.8c-10.5-3.2-21-3.2-30.5 0Z" fill="#3b8060" />
        <rect x="-19" y="-1.5" width="38" height="8" rx="4" fill="#f9efc8" />
        <circle cx="9.5" cy="-21.5" r="5" fill="#f9efc8" />
      </g>

      {/* Hộp quà xanh đồng tỉ lệ & phong cách với hộp quà dưới cây thông */}
      <rect x="81" y="99" width="23" height="14" rx="2.4" fill="#255f4a" />
      <rect x="79.5" y="96.5" width="26" height="5" rx="1.5" fill="#3b8060" />
      <path
        d="M92.5 113V96.5c-6.5 0-7.5-4.3-5-4.3 1.8 0 3.5 1.8 5 4.3 1.5-2.5 3.2-4.3 5-4.3 2.5 0 1.5 4.3-5 4.3"
        fill="none"
        stroke="#f2c76b"
        strokeWidth="2"
        strokeLinejoin="round"
      />

      {/* Lấp lánh vàng đồng bộ */}
      <path d="M20 42v7m-3.5-3.5h7m76-12v7m-3.5-3.5h7" stroke="#e8b852" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

const CHRISTMAS_ICONS = {
  tasks: (
    <>
      <rect x="5" y="6" width="18" height="19" rx="3" fill="#265b48" />
      <rect x="8" y="8" width="12" height="14" rx="1.5" fill="#fff8e9" />
      <path d="m10.5 15.5 2.2 2.2 4.8-5" fill="none" stroke="#34765a" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M6 8C7 3 11 1 16 2c3 1 2 4 4 6Z" fill="#c53544" />
      <path d="M6 8h13" stroke="#fff9ed" strokeWidth="2.6" strokeLinecap="round" />
      <circle cx="20" cy="7" r="1.6" fill="#fff9ed" />
    </>
  ),
  gift: (
    <>
      <rect x="5" y="12" width="18" height="13" rx="2" fill="#bc3342" />
      <rect x="3.5" y="9" width="21" height="5" rx="1.5" fill="#d84f57" />
      <path d="M14 24.5V9c-7 0-9-3.7-6.7-5.1C9.6 2.5 13 5 14 9c1-4 4.4-6.5 6.7-5.1C23 5.3 21 9 14 9" fill="none" stroke="#f5d37b" strokeWidth="2" strokeLinejoin="round" />
    </>
  ),
  calendar: (
    <>
      <rect x="4" y="6" width="20" height="19" rx="3.5" fill="#2b624d" />
      <rect x="6" y="10" width="16" height="13" rx="1.5" fill="#fff8e9" />
      <path d="M4 9a3 3 0 0 1 3-3h14a3 3 0 0 1 3 3v2H4Z" fill="#c43b48" />
      <path d="M9 4v4m10-4v4" stroke="#f7d279" strokeWidth="2" strokeLinecap="round" />
      <path d="m14 12 2.3 3.4h-1l2 3.2h-6.6l2-3.2h-1Z" fill="#3e8160" />
      <rect x="13.3" y="18" width="1.4" height="2.5" rx=".5" fill="#b77e53" />
    </>
  ),
  travel: (
    <>
      <rect x="4" y="8" width="20" height="16" rx="3.5" fill="#4b8161" />
      <path d="M10 8V5.5A2.5 2.5 0 0 1 12.5 3h3A2.5 2.5 0 0 1 18 5.5V8" fill="none" stroke="#285e47" strokeWidth="2" />
      <path d="M8 8v16m12-16v16" stroke="#eace8a" strokeWidth="2" />
      <circle cx="16" cy="15.5" r="4.3" fill="#c93747" />
      <path d="M16 13v5m-2.5-2.5h5" stroke="#fff9ee" strokeWidth="1.4" strokeLinecap="round" />
    </>
  ),
  thanks: (
    <>
      <path d="M8 15V8.5a5 5 0 0 1 10 0v3l2-2a2.1 2.1 0 0 1 3 3l-4 4.5c-.5.7-.8 1.4-.8 2.6v2H8Z" fill="#bf3647" />
      <rect x="6.5" y="20" width="13.5" height="5" rx="2" fill="#fff8eb" />
      <path d="M12.8 15.6c-4.5-2.7-1.6-5.2.2-3.1 2.5-2.2 4.1.7-.2 3.1Z" fill="#f7d481" />
      <path d="M9 23h8" stroke="#ead9c5" strokeWidth="1.2" strokeLinecap="round" />
    </>
  ),
  documents: (
    <>
      <path d="M3 8a2 2 0 0 1 2-2h7l2 3h9a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" fill="#285f48" />
      <rect x="9" y="4" width="12" height="13" rx="1.5" fill="#fff8e9" />
      <path d="M12 7.5h6m-6 3h6" stroke="#c8b78d" strokeWidth="1.3" strokeLinecap="round" />
      <rect x="3" y="13" width="22" height="11" rx="2" fill="#4b8864" />
      <path d="M3 17h22m-9-4v11" stroke="#d84f57" strokeWidth="2.2" />
    </>
  ),
  bell: (
    <>
      <circle cx="14" cy="23" r="2.8" fill="#bd8137" />
      <path d="M6 11a8 8 0 0 1 16 0v3c0 4 4 5 3 7H3c-1-2 3-3 3-7Z" fill="#e9b450" />
      <path d="M4.5 19.5h19a1.5 1.5 0 1 1 0 3h-19a1.5 1.5 0 1 1 0-3Z" fill="#d9943e" />
      <path d="M14 5C5 5 7-2 14 5c7-7 9 0 0 0Zm0 0-5 3m5-3 5 3" stroke="#c43b48" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" fill="none" />
    </>
  ),
};

export type ChristmasIconName = keyof typeof CHRISTMAS_ICONS;

export function ChristmasIcon({ name, className }: { name: ChristmasIconName; className: string }) {
  return (
    <svg className={className} viewBox="0 0 28 28" aria-hidden="true" focusable="false">
      {CHRISTMAS_ICONS[name]}
    </svg>
  );
}

export type ChristmasStatIconName = Extract<ChristmasIconName, "bell" | "calendar" | "gift">;

const STAT_ACCENTS: Record<ChristmasStatIconName, { backdrop: string; ribbon: string }> = {
  bell: { backdrop: "#fff3d5", ribbon: "#c43b48" },
  calendar: { backdrop: "#e8f2e5", ribbon: "#3e8160" },
  gift: { backdrop: "#fbe8e7", ribbon: "#c43b48" },
};

export function ChristmasStatArt({ name }: { name: ChristmasStatIconName }) {
  const { backdrop, ribbon } = STAT_ACCENTS[name];

  return (
    <>
      <svg
        className="tf-home-stat-background pointer-events-none absolute inset-0 -z-10 size-full"
        viewBox="0 0 120 120"
        preserveAspectRatio="none"
        aria-hidden="true"
        focusable="false"
      >
        <path d="M0 109c21-13 37-13 60-2s42 8 60-4v17H0Z" fill="#fff" fillOpacity=".58" />
        <g fill="var(--tf-stat-pattern)">
          <path d="M14 12l1.5 4.5L20 18l-4.5 1.5L14 24l-1.5-4.5L8 18l4.5-1.5Z" />
          <path d="M106 67l1.4 3.6 3.6 1.4-3.6 1.4L106 77l-1.4-3.6L101 72l3.6-1.4Z" />
          <circle cx="110" cy="23" r="2" />
          <circle cx="9" cy="53" r="1.6" />
          <circle cx="21" cy="83" r="1.7" />
          <circle cx="102" cy="100" r="1.6" />
        </g>
      </svg>
      <svg
        className="tf-home-stat-decoration pointer-events-none mx-auto mb-1.5 block h-9 w-full max-w-16 sm:h-11 sm:max-w-[76px]"
        viewBox="0 0 72 44"
        aria-hidden="true"
        focusable="false"
      >
        <path
          d="M16 19C18 10 22 6 32 5c12-2 23 4 26 13 4 10-1 21-15 22H30c-12-1-17-11-14-21Z"
          fill={backdrop}
        />
        <path d="M8 24q-4-4 0-8m56 8q5-2 5-7" fill="none" stroke={ribbon} strokeWidth="1.6" strokeLinecap="round" />
        <path d="m13 4 1.3 2.9 2.9 1.3-2.9 1.3-1.3 2.9-1.3-2.9-2.9-1.3 2.9-1.3Z" fill="#dfaa46" />
        <path d="m61 28 1.2 2.8 2.8 1.2-2.8 1.2-1.2 2.8-1.2-2.8-2.8-1.2 2.8-1.2Z" fill="#dfaa46" />
        <circle cx="61" cy="8" r="2.2" fill="#c43b48" />
        <circle cx="12" cy="34" r="2.3" fill="#3e8160" />
        <circle cx="67" cy="39" r="1.4" fill="#3e8160" />
        <g transform="translate(17 2) scale(1.36)">{CHRISTMAS_ICONS[name]}</g>
      </svg>
    </>
  );
}

const ORNAMENT_COLORS = ["#c8302c", "#d9a441", "#1f5d3a", "#a8d431", "#c8302c"];

/** Quả châu treo từ mép trên của khung chứa (khung cần position: relative). */
export function HangingOrnaments({
  items,
}: {
  items: { left: string; string: number; size?: number; desktopOnly?: boolean }[];
}) {
  return (
    <span aria-hidden="true" className="tf-ornaments">
      {items.map((item, index) => {
        const size = item.size ?? 22;
        const color = ORNAMENT_COLORS[index % ORNAMENT_COLORS.length];
        const style: Record<string, string> = {
          left: item.left,
          marginLeft: `${-(size + 4) / 2}px`,
          "--tf-delay": `${index * 0.25}s`,
        };
        return (
          <span
            key={index}
            className={`tf-ornament${item.desktopOnly ? " hidden sm:block" : ""}`}
            style={style as CSSProperties}
          >
            <svg width={size + 4} height={item.string + size + 6} viewBox={`0 0 ${size + 4} ${item.string + size + 6}`}>
              <line x1={(size + 4) / 2} y1="0" x2={(size + 4) / 2} y2={item.string} stroke="#b9c2cc" strokeWidth="1" />
              <rect x={(size + 4) / 2 - 3.5} y={item.string - 1} width="7" height="5" rx="1.2" fill="#c9a24a" />
              <circle cx={(size + 4) / 2} cy={item.string + 4 + size / 2} r={size / 2} fill={color} />
              <ellipse
                cx={(size + 4) / 2 - size * 0.18}
                cy={item.string + 4 + size * 0.32}
                rx={size * 0.14}
                ry={size * 0.09}
                fill="#fff"
                fillOpacity="0.55"
                transform={`rotate(-30 ${(size + 4) / 2 - size * 0.18} ${item.string + 4 + size * 0.32})`}
              />
            </svg>
          </span>
        );
      })}
    </span>
  );
}

/** Nhành ô rô (hai lá và ba quả đỏ) để gắn ở góc thẻ. */
export function HollySprig({ className = "" }: { className?: string }) {
  const leaf =
    "M0 0 C6 -6 10 -4 14 -10 C16 -4 22 -4 26 -8 C26 -2 32 0 36 -2 C32 4 34 8 30 12 C26 8 20 10 16 14 C14 8 8 8 2 10 C4 6 2 2 0 0 Z";
  return (
    <svg aria-hidden="true" viewBox="0 0 80 56" className={`tf-holly ${className}`}>
      <g transform="translate(38 30) rotate(-160)">
        <path d={leaf} fill="#1f5d3a" />
        <path d="M2 2 L32 0" stroke="#3f8a54" strokeWidth="1.2" />
      </g>
      <g transform="translate(42 30) rotate(-20)">
        <path d={leaf} fill="#2a7046" />
        <path d="M2 2 L32 0" stroke="#4f9a62" strokeWidth="1.2" />
      </g>
      <circle cx="36" cy="32" r="5.5" fill="#c8302c" />
      <circle cx="45" cy="33" r="5.5" fill="#b3241f" />
      <circle cx="40.5" cy="25" r="5.5" fill="#d63a33" />
      <circle cx="39" cy="23.5" r="1.6" fill="#fff" fillOpacity="0.6" />
    </svg>
  );
}
