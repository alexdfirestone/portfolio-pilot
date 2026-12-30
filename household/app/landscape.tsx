// Offset contours keep the illustration deterministic at every viewport size.
const ridges = [
  ['#c0dfd6', [223, 227, 205, 216, 185, 165, 200, 175, 148, 170, 135, 174, 158, 114, 146]],
  ['#97cbbf', [260, 238, 235, 223, 194, 211, 214, 192, 202, 180, 155, 176, 149, 168, 130]],
  ['#6cb3a7', [260, 251, 227, 246, 212, 231, 226, 206, 187, 202, 226, 207, 178, 149, 166]],
  ['#418e83', [300, 270, 262, 256, 246, 230, 247, 254, 227, 212, 235, 211, 217, 185, 151]],
  ['#24695f', [305, 301, 298, 288, 272, 280, 264, 246, 254, 265, 245, 233, 215, 210, 192]],
  ['#134e46', [330, 328, 325, 306, 302, 309, 280, 274, 288, 280, 268, 249, 243, 221, 226]],
] as const

function ridge(heights: readonly number[], layer: number) {
  const points: number[] = []
  for (let x = 0; x < 840; x++) {
    const i = Math.floor(x / 60),
      t = x / 60 - i
    const v = x + layer * 237
    const shape = heights[i] + (heights[i + 1] - heights[i]) * (t * t * (3 - 2 * t))
    const ripple =
      3 * Math.sin(v / 11) + 1.6 * Math.cos(v / 4.5) + Math.sin(v / 2) + 1.2 * Math.sin(v * 117)
    const trees = layer > 2 ? Math.pow(Math.abs(Math.sin(v * 43)), 5) * (layer - 2) * 2 : 0
    points.push(Math.round(shape + ripple - trees))
  }
  return (
    'M0 320V' +
    points[0] +
    'l' +
    points
      .slice(1)
      .map((y, i) => '1 ' + (y - points[i]))
      .join(' ') +
    'V320Z'
  )
}
export default function Landscape() {
  return (
    <svg className="landscape" aria-hidden="true" viewBox="0 0 840 300" preserveAspectRatio="none">
      <defs>
        <linearGradient id="sky" x2="0" y2="1">
          <stop stopColor="#dff1ef" />
          <stop offset=".62" stopColor="#fff7e6" />
          <stop offset="1" stopColor="#dceee5" />
        </linearGradient>
        <linearGradient id="fade">
          <stop stopColor="#eef6f1" />
          <stop offset=".18" stopColor="#eef6f1" stopOpacity=".92" />
          <stop offset=".69" stopColor="#eef6f1" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="mist" x2="0" y2="1">
          <stop stopColor="#ffffff" stopOpacity="0" />
          <stop offset="1" stopColor="#f6fff1" stopOpacity=".55" />
        </linearGradient>
        <linearGradient id="sun" x2="0" y2="1">
          <stop stopColor="#ffd69e" />
          <stop offset="1" stopColor="#fff2cf" />
        </linearGradient>
        <filter id="paper">
          <feTurbulence
            type="fractalNoise"
            baseFrequency=".77"
            numOctaves="3"
            stitchTiles="stitch"
          />
        </filter>
        <g id="pine">
          <path d="M0 0 -2.5 9 -1 8 -4 15 -2 14 -5.5 21 -3 20 -7 27 -1 26 -1 30 1 30 1 26 7 27 3 20 5.5 21 2 14 4 15 1 8 2.5 9Z" />
        </g>
      </defs>
      <path fill="url(#sky)" d="M0 0H840V300H0Z" />
      <circle cx="514" cy="151" r="54" fill="url(#sun)" />
      <g fill="white" opacity=".69">
        <path d="M310 102q28-4 47-4 14-11 28-5 21-18 44 3 12-1 22 3l60 3Z" />
        <path d="M655 124q20-6 47-6 23-14 33-6 17-9 34 5l64 7Z" />
      </g>
      {ridges.map(([fill, heights], i) => (
        <g key={fill}>
          <path fill={fill} d={ridge(heights, i)} />
          {i > 2 &&
            Array.from({ length: 105 }, (_, j) => {
              const x = 540 + ((j * 43) % 300)
              const index = Math.floor(x / 60),
                t = x / 60 - index
              const y = heights[index] + (heights[index + 1] - heights[index]) * t
              const scale =
                ((i - 2) ** 2 * 0.14 * (0.26 + 0.76 * Math.sin(j * 766) ** 2) * (x - 510)) / 315
              return (
                <use
                  href="#pine"
                  fill={fill}
                  key={j}
                  transform={`translate(${x} ${Math.round(y - 22 * scale + 2)}) scale(${scale.toFixed(2)})`}
                />
              )
            })}
          {i < 5 && <path fill="url(#mist)" d={ridge(heights, i)} />}
        </g>
      ))}
      <path fill="url(#fade)" d="M0 0H840V300H0Z" />
      <path
        d="M0 0H840V300H0Z"
        opacity=".12"
        filter="url(#paper)"
        style={{ mixBlendMode: 'multiply' }}
      />
      <path
        d="M122 215 C236 242 375 181 373 136 C371 101 316 129 359 151 C401 173 487 63 631 84"
        fill="none"
        stroke="#357c71"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeDasharray="4 7"
      />
      <g transform="translate(638 32) rotate(5 39 35)">
        <path fill="#2b9683" d="M-8 38 88 0 26 48Z" />
        <path fill="#0e594c" d="M26 48 88 0 30 70Z" />
        <path fill="#073f37" d="M30 70 88 0 49 55Z" />
        <path fill="#18826d" d="M88 0 37 49 70 68Z" />
        <path fill="#a1d8be" d="M26 48 88 0 20 46Z" />
      </g>
    </svg>
  )
}
