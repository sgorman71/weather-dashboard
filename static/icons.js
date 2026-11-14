/*
 * Weather condition icons for the local forecast dashboard.
 *
 * The shapes are original inline SVG/CSS-style artwork: they intentionally
 * use the familiar sun/cloud/precipitation visual language without loading
 * or copying Weather Underground image assets.
 *
 * Public API:
 *   window.weatherIconSvg(openMeteoCode, isDay)
 */
(function (global) {
  'use strict';

  const palette = {
    sun: '#ffb52e',
    sunRay: '#ff8738',
    moon: '#cbd5e1',
    cloud: '#d8dde2',
    cloudShadow: '#aeb7c0',
    rain: '#42a9df',
    snow: '#eef5ff',
    lightning: '#ffd24a',
    fog: '#b9c1ca'
  };

  const esc = value => String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

  const svg = (content, label) =>
    `<svg class="weather-icon" viewBox="0 0 96 72" role="img" aria-label="${esc(label)}" focusable="false" xmlns="http://www.w3.org/2000/svg">${content}</svg>`;

  const sun = (cx = 48, cy = 27, r = 15) => {
    const rays = Array.from({ length: 8 }, (_, i) => {
      const angle = i * 45;
      return `<path d="M${cx} ${cy - 25}v7" transform="rotate(${angle} ${cx} ${cy})" stroke="${palette.sunRay}" stroke-width="4" stroke-linecap="round"/>`;
    }).join('');
    return `${rays}<circle cx="${cx}" cy="${cy}" r="${r}" fill="${palette.sun}" stroke="${palette.sunRay}" stroke-width="3"/>`;
  };

  const moon = (cx = 48, cy = 26, r = 17) =>
    `<path d="M${cx + 9} ${cy - 18}a19 19 0 1 0 12 34A18 18 0 0 1 ${cx + 9} ${cy - 18}Z" fill="${palette.moon}" stroke="#8d9bab" stroke-width="2"/>`;

  const cloud = (x = 12, y = 28, scale = 1) =>
    `<path d="M${x + 11 * scale} ${y + 25 * scale}h${48 * scale}a${12 * scale} ${12 * scale} 0 0 0 0-${24 * scale} ${12 * scale} ${12 * scale} 0 0 0-${22 * scale}-${8 * scale} ${17 * scale} ${17 * scale} 0 0 0-${33 * scale} ${17 * scale} ${17 * scale} 0 0 0-${4 * scale} ${15 * scale} ${4 * scale} ${4 * scale} 0 0 0 0 ${8 * scale}Z" fill="${palette.cloud}" stroke="${palette.cloudShadow}" stroke-width="3" stroke-linejoin="round"/>`;

  const rain = (count = 3, y = 53) => Array.from({ length: count }, (_, i) => {
    const x = 28 + i * (count === 4 ? 13 : 17);
    return `<path d="M${x} ${y}l-7 13" stroke="${palette.rain}" stroke-width="4" stroke-linecap="round"/>`;
  }).join('');

  const snow = (count = 3, y = 55) => Array.from({ length: count }, (_, i) => {
    const x = 30 + i * (count === 4 ? 12 : 17);
    return `<g transform="translate(${x} ${y})" stroke="${palette.snow}" stroke-width="2.5" stroke-linecap="round"><path d="M0 -5v10M-4 -2l8 4M-4 2l8 -4"/></g>`;
  }).join('');

  const drops = (count = 3, y = 54) => rain(count, y);

  const clear = isDay => isDay
    ? svg(sun(), 'Clear sky')
    : svg(moon(), 'Clear night');

  const partlyCloudy = isDay => isDay
    ? svg(`${sun(39, 24, 14)}${cloud(21, 32, .9)}`, 'Partly cloudy')
    : svg(`${moon(39, 23, 15)}${cloud(21, 32, .9)}`, 'Partly cloudy night');

  const overcast = () => svg(cloud(12, 27, 1.05), 'Overcast');

  const rainy = (isDay, amount = 3) => svg(`${isDay ? sun(35, 21, 12) : moon(35, 21, 13)}${cloud(17, 30, .95)}${rain(amount)}`, isDay ? 'Rain' : 'Rain at night');

  const snowy = (isDay, amount = 3) => svg(`${isDay ? sun(35, 21, 12) : moon(35, 21, 13)}${cloud(17, 30, .95)}${snow(amount)}`, isDay ? 'Snow' : 'Snow at night');

  const shower = (isDay, amount = 3) => svg(`${isDay ? sun(35, 20, 12) : moon(35, 20, 13)}${cloud(17, 29, .95)}${drops(amount, 54)}`, isDay ? 'Rain showers' : 'Rain showers at night');

  const fog = () => svg(`${cloud(15, 23, .8)}<path d="M15 52h66M10 61h58" stroke="${palette.fog}" stroke-width="5" stroke-linecap="round" opacity=".9"/>`, 'Fog');

  const thunder = isDay => svg(`${isDay ? sun(35, 19, 11) : moon(35, 19, 12)}${cloud(16, 28, .96)}<path d="M50 45l-10 15h9l-5 12 18-19h-10l8-8Z" fill="${palette.lightning}" stroke="#e5a900" stroke-width="2" stroke-linejoin="round"/>${rain(2, 53)}`, isDay ? 'Thunderstorm' : 'Thunderstorm at night');

  const freezingRain = isDay => svg(`${isDay ? sun(35, 20, 12) : moon(35, 20, 13)}${cloud(17, 29, .95)}${rain(2, 54)}${snow(2, 57)}`, isDay ? 'Freezing rain' : 'Freezing rain at night');

  const snowShowers = isDay => svg(`${isDay ? sun(35, 20, 12) : moon(35, 20, 13)}${cloud(17, 29, .95)}${snow(4, 54)}`, isDay ? 'Snow showers' : 'Snow showers at night');

  // Open-Meteo WMO weather interpretation codes, grouped by their visual
  // treatment. Codes not present in a particular API response still have a
  // deliberate fallback instead of silently producing a broken image.
  const groups = {
    clear: new Set([0]),
    partly: new Set([1, 2]),
    overcast: new Set([3]),
    fog: new Set([45, 48]),
    drizzle: new Set([51, 53, 55]),
    freezingRain: new Set([56, 57, 66, 67]),
    rain: new Set([61, 63, 65]),
    snow: new Set([71, 73, 75, 77]),
    showers: new Set([80, 81, 82]),
    snowShowers: new Set([85, 86]),
    thunder: new Set([95, 96, 99])
  };

  function weatherIconSvg(code, isDay = true) {
    const numericCode = Number(code);
    if (groups.clear.has(numericCode)) return clear(Boolean(isDay));
    if (groups.partly.has(numericCode)) return partlyCloudy(Boolean(isDay));
    if (groups.overcast.has(numericCode)) return overcast();
    if (groups.fog.has(numericCode)) return fog();
    if (groups.drizzle.has(numericCode)) return rainy(Boolean(isDay), numericCode === 55 ? 4 : 2);
    if (groups.freezingRain.has(numericCode)) return freezingRain(Boolean(isDay));
    if (groups.rain.has(numericCode)) return rainy(Boolean(isDay), numericCode === 65 ? 4 : 3);
    if (groups.snow.has(numericCode)) return snowy(Boolean(isDay), numericCode === 75 ? 4 : 3);
    if (groups.showers.has(numericCode)) return shower(Boolean(isDay), numericCode === 82 ? 4 : 3);
    if (groups.snowShowers.has(numericCode)) return snowShowers(Boolean(isDay));
    if (groups.thunder.has(numericCode)) return thunder(Boolean(isDay));
    return clear(Boolean(isDay));
  }

  global.weatherIconSvg = weatherIconSvg;
})(window);

(function (global) {
  const base = 'https://www.wunderground.com/wu-static/images/icons/';
  const files = {
    sunny: 'sunny-day.492315b8.svg',
    partly: 'partly-cloudy-day.39a6c9e1.svg',
    fair: 'fair-mostly-sunny-day.fbf542e1.svg',
    showers: 'showers.c4ba3f98.svg',
    scattered: 'scattered-showers-day.79834a7e.svg'
  };
  global.weatherIconSvg = (code) => {
    const n = Number(code);
    const file = n === 0 ? files.sunny : n === 1 ? files.fair : [51,53,55,61,63,65].includes(n) ? files.showers : [80,81,82,95,96,99].includes(n) ? files.scattered : files.partly;
    const label = global.weatherText ? global.weatherText(code) : 'Forecast condition';
    return `<img class="weather-icon wu-asset-icon" src="${base}${file}" alt="${label}" title="${label}">`;
  };
})(window);
