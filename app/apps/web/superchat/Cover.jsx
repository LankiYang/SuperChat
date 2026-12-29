import React from "react";

// The palettes share a single 480 by 112 landscape and different lighting.
const daylight = {
  leaf: [
    "#cee9de",
    "#fff5cd",
    "#fffef0",
    "#bedbc4",
    "#a6cca9",
    "#78ae8c",
    "#519979",
    "#29705a",
    "#aadbd0",
    "#f5fae4",
    "#225747",
    "#fffceb",
  ],
  sky: [
    "#92ceff",
    "#ffeed5",
    "#fff5c3",
    "#81bcf1",
    "#7eafea",
    "#508ed4",
    "#1961b5",
    "#12519c",
    "#78cbf5",
    "#d1edff",
    "#174785",
    "#fff8da",
  ],
  jade: [
    "#82d9d4",
    "#ffefce",
    "#ffda87",
    "#8fcfcc",
    "#73beb6",
    "#41a39b",
    "#19877a",
    "#096363",
    "#5ecaba",
    "#d6f5dc",
    "#064f56",
    "#fff5d2",
  ],
  iris: [
    "#b4acf9",
    "#ffd9c2",
    "#fff1b6",
    "#e89fc6",
    "#ac94e7",
    "#8976d1",
    "#6c54b3",
    "#503f94",
    "#c399e6",
    "#ffdbc6",
    "#3f327f",
    "#fff1d9",
  ],
};
const night = {
  leaf: [
    "#182724",
    "#71937e",
    "#e2f4c5",
    "#527d6e",
    "#436d5b",
    "#2e5d4d",
    "#164438",
    "#12392f",
    "#316659",
    "#9dc8a5",
    "#0b2c26",
    "#edf6d8",
  ],
  sky: [
    "#102450",
    "#606ab1",
    "#f7f5d2",
    "#495997",
    "#384a87",
    "#233e79",
    "#132e60",
    "#0c2246",
    "#2c5d94",
    "#808ac2",
    "#091932",
    "#d6ecff",
  ],
  jade: [
    "#072f40",
    "#4f918f",
    "#d0ffe9",
    "#376978",
    "#295f72",
    "#1e5258",
    "#123e49",
    "#0b2834",
    "#215969",
    "#6eaeb4",
    "#061d2c",
    "#a4eee3",
  ],
  iris: [
    "#23184b",
    "#a3689d",
    "#ffe7cb",
    "#824d95",
    "#6f539d",
    "#553d84",
    "#3a2c70",
    "#271d52",
    "#573e85",
    "#b882b3",
    "#1b133d",
    "#efdaff",
  ],
};
// A geometric seed, independent of an element's position within the rendered group.
const seeds = (count) => Array.from({ length: count }, (_, seed) => seed);
function Pine({ x, y, scale, fill }) {
  return (
    <path
      d="M0 -24 -3 -16 -1 -16 -5 -10 -2 -10 -7 -3 -1 -4 -1 0 1 0 1 -4 7 -3 2 -10 5 -10 1 -16 3 -16Z"
      fill={fill}
      transform={`translate(${x} ${y})scale(${scale})`}
    />
  );
}
function Cover({ theme, color }) {
  const dark = theme === "dark",
    colors = (dark ? night : daylight)[color] || daylight.sky;
  const [top, haze, sun, far, mid, ridge, bank, near, lake, glow, ink, light] = colors;
  return (
    <div className="landscape" aria-hidden="true">
      <svg
        aria-hidden="true"
        viewBox="0 0 480 112"
        xmlns="http://www.w3.org/2000/svg"
        preserveAspectRatio="xMidYMid slice"
      >
        <defs>
          <linearGradient id="sky-color" x1="0" y1="0" x2="0" y2="1">
            <stop stopColor={top} />
            <stop offset=".66" stopColor={haze} />
            <stop offset="1" stopColor={haze} />
          </linearGradient>
          <linearGradient id="lake-light">
            <stop stopColor={lake} />
            <stop offset=".63" stopColor={glow} />
            <stop offset="1" stopColor={lake} />
          </linearGradient>
          <linearGradient id="ridge-light">
            <stop stopColor={ridge} />
            <stop offset=".53" stopColor={mid} />
            <stop offset="1" stopColor={ridge} />
          </linearGradient>
          <radialGradient id="sun-light">
            <stop stopColor={sun} stopOpacity=".76" />
            <stop offset="1" stopColor={sun} stopOpacity="0" />
          </radialGradient>
          <g id="bird" stroke={ink} strokeWidth="1" strokeLinecap="round" fill="none">
            <path d="M0 1.5Q3 0 6 3Q8 0 11 0" />
          </g>
        </defs>
        <path fill="url(#sky-color)" d="M0 0H480V112H0Z" />
        <ellipse cx="313" cy="36" rx="86" ry="62" fill="url(#sun-light)" opacity={dark ? 0.26 : 0.67} />
        <circle cx="313" cy="34" r="15.5" fill={sun} />
        {dark &&
          seeds(47).map((i) => (
            <circle
              key={i}
              cx={(i * 241.63 + 96) % 480}
              cy={(i * 13.67 + 1) % 43}
              fill={light}
              opacity={0.35 + (i % 4) * 0.15}
              r={i % 5 ? 0.42 : 0.86}
            />
          ))}
        <g fill={light} opacity={dark ? 0.13 : 0.62}>
          <path d="M31 28C50 26 53 24 64 25C73 15 90 16 102 24Q115 22 128 27L141 29H31Z" />
          <path d="M214 39L237 37Q248 33 261 37Q275 37 303 40H214Z" />
          <path d="M357 23Q381 22 396 18Q403 10 419 14L430 19L459 23Z" />
        </g>
        <g opacity=".73">
          <use href="#bird" transform="translate(154 22)scale(.86)" />
          <use href="#bird" transform="translate(170 15)scale(.55)" />
          <use href="#bird" transform="translate(182 23)scale(.58)" />
        </g>
        <path
          fill={far}
          opacity=".72"
          d="M0 49 53 36 98 49 125 36 138 38 168 53 207 38 219 41 238 46 246 45 273 55 295 51 306 52 343 40 360 43 392 33 420 45 480 24V75H0Z"
        />
        <path
          fill={mid}
          opacity=".9"
          d="M0 38 32 29Q64 34 88 47L102 50L128 46L170 57L203 47L220 52L232 50L261 61L280 57L305 62L330 57L348 56L359 51L377 52L417 32L450 41L480 40V76H0Z"
        />
        <path
          fill="url(#ridge-light)"
          d="M0 28C28 35 56 46 84 54Q120 48 155 60Q166 58 180 61C201 69 221 65 260 72L297 73C340 60 355 66 398 51Q438 48 480 33V80H0Z"
        />
        <path
          fill={bank}
          opacity=".9"
          d="M0 33C60 48 73 66 121 64C140 63 160 71 180 73L247 77H0ZM480 38C452 48 437 56 412 58S366 73 314 77H480Z"
        />
        <path d="M0 76H480V112H0Z" fill="url(#lake-light)" />
        <g opacity={dark ? 0.75 : 0.86} fill={light}>
          {seeds(14).map((i) => (
            <rect
              key={i}
              x={302 + Math.sin(i * 1.69) * 9 - i / 2}
              y={77 + i * 2.45}
              width={11 + ((i * 17) % 19)}
              height={i % 3 === 0 ? 0.9 : 0.57}
              rx=".5"
            />
          ))}
          {seeds(31).map((i) => (
            <rect
              key={i}
              x={84 + ((i * 83) % 292)}
              y={79 + ((i * 13.47) % 31)}
              width={3 + (i % 15)}
              height=".66"
              rx=".4"
              opacity=".83"
            />
          ))}
        </g>
        <path fill={near} d="M0 42Q32 55 61 63C96 68 108 80 170 82Q110 89 0 90Z" />
        <path fill={near} d="M480 48C445 53 428 70 401 76L360 82L480 85Z" />
        {seeds(38).map((i) => {
          const x = i * 2.5;
          return (
            <Pine key={i} x={x} y={47 + x * 0.31} scale={(1 - x / 123) * (0.24 + ((i * 1.47) % 0.62))} fill={near} />
          );
        })}
        {seeds(29).map((i) => {
          const x = i * 2.8;
          return (
            <Pine
              key={i}
              x={480 - x}
              y={53 + x * 0.32}
              scale={(1 - x / 105) * (0.19 + ((i * 1.31) % 0.54))}
              fill={near}
            />
          );
        })}
        <g transform="translate(243 91)">
          <path d="M-9 -1H10L7 2H-6Z" fill={ink} />
          <path d="M-.1 -2V-20" stroke={ink} strokeWidth=".67" />
          <path d="M-1 -19V-2H-9Q-7 -10 -1 -19ZM1 -15V-2H8Z" fill={light} />
          <path d="M-8 5H7M-3 7H5" stroke={near} opacity=".6" strokeWidth=".55" />
        </g>
        <path
          fill={ink}
          d="M0 69Q35 73 68 89Q94 91 133 98H77Q135 108 204 112H0ZM480 69C452 79 447 85 420 89L384 96H419Q390 107 359 112H480Z"
        />
        {seeds(25).map((i) => (
          <Pine key={i} x={i * 3.15} y={74 + i * 0.91} fill={ink} scale={(1 - i / 32) * (0.42 + ((i * 1.314) % 1.1))} />
        ))}
        {seeds(19).map((i) => (
          <Pine
            key={i}
            x={480 - i * 3.5}
            y={75 + i * 1.22}
            fill={ink}
            scale={(1 - i / 22) * (0.56 + ((i * 1.263) % 1.1))}
          />
        ))}
      </svg>
    </div>
  );
}
export default React.memo(Cover);
