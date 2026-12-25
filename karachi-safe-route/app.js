const KARACHI = L.latLngBounds([24.75, 66.65], [25.20, 67.60]);
const map = L.map("map", { maxBounds: KARACHI, minZoom: 11 }).setView([24.8900, 67.0600], 12);
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  attribution: "&copy; OpenStreetMap contributors"
}).addTo(map);

ZONES.forEach(z => L.circle([z.lat, z.lng], { radius: z.radius, color: "#c4161c", weight: 1 })
  .addTo(map).bindPopup(`${z.name}: ${z.type} risk`));

const $ = id => document.getElementById(id);
const routeLayer = L.layerGroup().addTo(map);
let myPos = null, me = null;

// Distance in metres from zone centre to the road piece a-b ([lng, lat])
function distToSegment(z, a, b) {
  const kx = 111320 * Math.cos(z.lat * Math.PI / 180), ky = 110540;
  const ax = (a[0] - z.lng) * kx, ay = (a[1] - z.lat) * ky;
  const dx = (b[0] - a[0]) * kx, dy = (b[1] - a[1]) * ky;
  const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(ax + t * dx, ay + t * dy);
}

function analyse(route) {
  const pts = route.geometry.coordinates, hits = new Set(), risky = [];
  let riskMetres = 0;
  for (let i = 1; i < pts.length; i++) {
    const inside = ZONES.filter(z => distToSegment(z, pts[i - 1], pts[i]) <= z.radius);
    if (!inside.length) continue;
    inside.forEach(z => hits.add(z));
    const seg = [[pts[i - 1][1], pts[i - 1][0]], [pts[i][1], pts[i][0]]];
    riskMetres += map.distance(seg[0], seg[1]);
    risky.push(seg);
  }
  return { route, hits: [...hits], risky, riskMetres };
}

async function getRoutes(points) {
  const path = points.map(p => `${p.lng},${p.lat}`).join(";");
  const extra = points.length === 2 ? "&alternatives=3" : "";
  const res = await fetch(`https://router.project-osrm.org/route/v1/driving/${path}?overview=full&geometries=geojson${extra}`);
  const data = await res.json();
  if (data.code !== "Ok") throw new Error("No route found.");
  return data.routes.map(analyse);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function findPlace(text) {
  const url = "https://nominatim.openstreetmap.org/search?format=json&limit=1&bounded=1" +
    "&viewbox=66.65,25.20,67.60,24.75&countrycodes=pk&q=" + encodeURIComponent(text);
  const data = await (await fetch(url)).json();
  if (!data.length) throw new Error(`"${text}" not found in Karachi.`);
  return L.latLng(+data[0].lat, +data[0].lon);
}

const best = list => list.sort((a, b) => a.riskMetres - b.riskMetres || a.route.duration - b.route.duration)[0];

async function plan() {
  $("go").disabled = true;
  $("msg").textContent = "Searching...";
  routeLayer.clearLayers();
  try {
    let start = myPos;
    if ($("from").value.trim()) { start = await findPlace($("from").value); await sleep(1100); }
    if (!start || !KARACHI.contains(start)) throw new Error("Type a start place inside Karachi.");
    if (!$("to").value.trim()) throw new Error("Type a destination.");
    const end = await findPlace($("to").value);

    const options = await getRoutes([start, end]);
    const fastest = options[0];
    let chosen = best([...options]);

    // Every option touches a risk zone: try going around each zone
    if (chosen.riskMetres > 0) {
      for (const z of chosen.hits.slice(0, 2)) {
        const d = (z.radius + 500) / 110540;
        for (const [y, x] of [[d, 0], [-d, 0], [0, d], [0, -d]]) {
          await sleep(1100); // free server: go slowly
          try {
            const detour = await getRoutes([start, L.latLng(z.lat + y, z.lng + x), end]);
            chosen = best([chosen, ...detour]);
          } catch (e) { /* skip this detour */ }
        }
      }
    }
    draw(fastest, chosen, start, end);
  } catch (e) {
    $("msg").textContent = e.message;
  }
  $("go").disabled = false;
}

function draw(fastest, chosen, start, end) {
  const line = (r, style) => L.geoJSON(r.route.geometry, { style }).addTo(routeLayer);
  if (fastest !== chosen) line(fastest, { color: "#666", dashArray: "8 8", weight: 4 });
  const main = line(chosen, { color: "#0b7a53", weight: 6 });
  chosen.risky.forEach(s => L.polyline(s, { color: "#c4161c", weight: 7 }).addTo(routeLayer));
  L.marker(start).addTo(routeLayer);
  L.marker(end).addTo(routeLayer);
  map.fitBounds(main.getBounds(), { padding: [30, 30] });

  const km = (chosen.route.distance / 1000).toFixed(1), min = Math.round(chosen.route.duration / 60);
  const warn = fastest.hits.map(z => `${z.name} (${z.type})`).join(", ");
  $("msg").textContent = `${km} km, about ${min} min without traffic. ` +
    (chosen.riskMetres ? "No clear route found; red parts are risky."
      : "No listed risk zone on the green route.") +
    (fastest !== chosen && warn ? ` Avoided: ${warn}.` : "");
}

// Live GPS and red alert
if (navigator.geolocation) {
  navigator.geolocation.watchPosition(p => {
    myPos = L.latLng(p.coords.latitude, p.coords.longitude);
    if (!me) me = L.circleMarker(myPos, { radius: 8, color: "#1556c0", fillOpacity: 1 }).addTo(map);
    else me.setLatLng(myPos);
    const z = ZONES.find(z => map.distance(myPos, [z.lat, z.lng]) <= z.radius);
    if (z && $("alert").hidden && navigator.vibrate) navigator.vibrate([300, 100, 300]);
    $("alert").hidden = !z;
    if (z) $("alert").textContent = `RED ALERT: you are in ${z.name} (${z.type} risk)`;
  }, () => { $("msg").textContent = "GPS is off. Type a start place."; }, { enableHighAccuracy: true });
}

$("go").addEventListener("click", plan);
