import { indexFFE, ffeRecord, ffeOverview, ffeStatusLabels } from "./ffe-context.mjs?v=ffe1";
import { matchesArchive, validDate, warningMatches, summarizeAges, indexContext } from "./fire-context.mjs?v=fire1";
import { qualifyingAlerts } from "./alerts.mjs";
import {
  regions,
  seasons,
  seasonForMonth,
  seasonMapColor,
  tiers,
  tierFor,
  hotspotMinimum,
  aggregate,
  heatBand,
  describeHeatPeriod,
  matchesWeather,
  officeRowsForFeatures,
  weatherClass,
  weatherTypes,
} from "./explorer.mjs?v=rockies2";

const $ = (id) => document.getElementById(id);
const fmt = (n) => n.toLocaleString("en-US");
const ARCHIVE_DELAY_MS = 75 * 60 * 1000;
const FIRE_DELAY_MS = 30 * 3600000;
const months = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
const dateFmt = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const dateText = (value) => {
  const d = new Date(value);
  return dateFmt.format(d) + " · " + d.toISOString().slice(11, 16) + " UTC";
};
const state = {
  rows: [],
  years: [],
  geo: null,
  events: new Map(),
  names: new Map(),
  selected: null,
  sort: "total_ffw",
  dir: -1,
  heat: "month",
  asShare: false,
  region: "all",
  basemap: "dark",
  view: "wfo",
  weather: "all",
  color: "season",
  filteredRows: [],
  filteredFeatures: [],
  scopeRows: [],
  scopeFeatures: [],
  limit: 16,
  meta: null,
  from: "", to: "", scar: "", perimeters: "", fireContext: null, fireError: false,
  ffeLayer:"", ffeContext:null, ffeError:false, ffeHeat:"month", ffePanel:"inventory",
};
const officeIds = new Set();
const officeRegions = new Map();
for (const region of regions) {
  for (const code of region.offices) {
    officeIds.add(code);
    officeRegions.set(code, region.name);
  }
}
const regionLayers = new Map();
const ffeMapEvents = new Map();
const mapOffices = new Map(),
  mapEvents = new Map();
const fullBounds = [
  [30.7, -125.15],
  [49.55, -100.0],
];
const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
let archiveRenderer,
  activeRenderer,
  map,
  baseLayer,
  officeGroup,
  historyGroup,
  liveGroup,
  fireGroup, fireRenderer, fireBusy = false,
  ffeGroup, ffeRenderer, ffeBusy=false,
  labelGroup,
  borderGroup,
  placeLayer,
  lastLiveFailed = false,
  lastAlerts = [],
  lastPoll = 0,
  activeBusy = false,
  archiveBusy = false,
  archiveInitialized = false,
  regionViewPinned = true,
  fittingRegion = false,
  pendingRegionFit = false,
  pendingSelectionFit = false;

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function link(label, href) {
  const a = el("a", label);
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener";
  return a;
}
function popup(title, subtitle, rows = [], href = null) {
  const box = el("div");
  box.append(el("strong", title), el("p", subtitle, "sub"));
  rows.filter(Boolean).forEach((text) => box.append(el("p", text)));
  if (href) box.append(link("Open IEM event record", href));
  return box;
}
function notifyArchive(text) {
  const box = $("archive-error");
  box.textContent = text;
  box.hidden = !text;
}
async function get(url, timeout = 25000) {
  const response = await fetch(url, {
    cache: "no-store",
    signal: AbortSignal.timeout(timeout),
  });
  if (!response.ok) throw new Error("HTTP " + response.status);
  return response;
}
function setLayer(parent, layer, on) {
  if (!parent || !layer) return;
  if (on && !parent.hasLayer(layer)) parent.addLayer(layer);
  else if (!on && parent.hasLayer(layer)) parent.removeLayer(layer);
}
function checkLayer(input, layer) {
  setLayer(map, layer, $(input).checked);
}
function selectedRegion() {
  return regions.find((r) => r.id === state.region);
}
function inScope(name) {
  return state.region === "all" || selectedRegion()?.name === name;
}
// Share the same viewport-aware padding and western framing between geographic
// presets and archive result fits. Small filtered footprints stay centered.
function fitWorkspaceBounds(extent, maxZoom, alignWesternEdge = false) {
  const size = map.getSize();
  const toolbar = document.querySelector(".map-tools");
  const top = Math.min(84, Math.max(38, (toolbar?.offsetHeight || 30) + 16));
  const bottom = size.y < 450 ? 30 : 27;
  map.stop();
  map.fitBounds(extent, {
    paddingTopLeft: [20, top],
    paddingBottomRight: [20, bottom],
    animate: false,
    maxZoom,
  });
  // Wide western views leave additional room toward the Pacific/legend instead
  // of exposing unnecessary space across the central United States.
  if (alignWesternEdge && size.x > size.y * 1.2) {
    const z = map.getZoom();
    const center = map.project(map.getCenter(), z);
    const nw = map.project(extent.getNorthWest(), z);
    const se = map.project(extent.getSouthEast(), z);
    const eastMargin = Math.max(36, Math.min(76, size.x * 0.085));
    const minCenterX = se.x + eastMargin - size.x / 2;
    const maxCenterX = nw.x - 20 + size.x / 2;
    if (minCenterX <= maxCenterX && minCenterX < center.x)
      map.setView(map.unproject([minCenterX, center.y], z), z, {animate:false});
  }
}
function fitRegion() {
  if (!map) return;
  regionViewPinned = true;
  // Preserve the immediate reset after an animated Leaflet zoom.
  if (map._animatingZoom) {
    if (!pendingRegionFit) {
      pendingRegionFit = true;
      map.once("zoomend", () => {
        pendingRegionFit = false;
        if (regionViewPinned) requestAnimationFrame(fitRegion);
      });
    }
    return;
  }
  fittingRegion = true;
  try {
    map.invalidateSize({pan: true, animate: false});
    const region = selectedRegion();
    const bounds = L.latLngBounds([]);
    for (const [name, group] of regionLayers)
      if ((!region || region.name === name) && group.bounds.isValid())
        bounds.extend(group.bounds);
    const extent = bounds.isValid() ? bounds : L.latLngBounds(fullBounds);
    fitWorkspaceBounds(extent, 8, state.region === "all");
  } finally { fittingRegion = false; }
}
const tiles = "https://server.arcgisonline.com/ArcGIS/rest/services/";
const esri =
  '<a href="https://www.esri.com/" target="_blank" rel="noopener">Esri</a>';
const osm =
  '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors';
const sources = {
  dark: [
    tiles + "Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}",
    esri + ", HERE, Garmin, " + osm + ", GIS user community",
    0.72,
    16,
  ],
  topo: [
    tiles + "World_Topo_Map/MapServer/tile/{z}/{y}/{x}",
    esri +
      ", USGS, NOAA, " +
      osm +
      ' · <a href="https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer" target="_blank" rel="noopener">All sources</a>',
    1,
    18,
  ],
  imagery: [
    tiles + "World_Imagery/MapServer/tile/{z}/{y}/{x}",
    esri + ", Vantor, Earthstar Geographics, GIS user community",
    1,
    19,
  ],
  osm: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png", osm, 1, 19],
};
function selectBasemap(id, writeUrl = true) {
  const radio = document.querySelector(
    'input[name="basemap"][value="' + id + '"]',
  );
  radio.checked = true;
  const previous = state.basemap;
  state.basemap = id;
  if (previous !== id && state.color === "season") applyColor();
  if (writeUrl) writePageSettings();
  if (!map) return;
  const [url, attribution, opacity, maxNativeZoom] = sources[id];
  if (baseLayer) map.removeLayer(baseLayer);
  $("map").dataset.basemap = id;
  $("tile-status").hidden = true;
  $("places-option").hidden = id !== "dark";
  if (!placeLayer)
    placeLayer = L.tileLayer(
      tiles + "Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}",
      {
        pane: "placeNames",
        opacity: 0.83,
        maxNativeZoom: 16,
        maxZoom: 19,
        updateWhenIdle: true,
      },
    );
  setLayer(map, placeLayer, id === "dark" && $("toggle-places").checked);
  const layer = L.tileLayer(url, {
    pane: "tiles",
    maxNativeZoom,
    maxZoom: 19,
    attribution,
    opacity,
    updateWhenIdle: true,
    keepBuffer: 1,
  });
  baseLayer = layer;
  let missing = false;
  layer.on("loading", () => {
    missing = false;
  });
  layer.on("tileerror", () => {
    if (baseLayer !== layer) return;
    missing = true;
    $("tile-status").textContent =
      " · " +
      radio.labels[0].textContent.trim() +
      " tiles unavailable here. Local terrain fills gaps.";
    $("tile-status").hidden = false;
  });
  layer.on("load", () => {
    if (baseLayer === layer) $("tile-status").hidden = !missing;
  });
  layer.addTo(map);
}
function setupMap() {
  if (!window.L) {
    $("map").textContent =
      "Map unavailable. The office table and exports are still available.";
    return;
  }
  map = L.map("map", {
    preferCanvas: true,
    zoomSnap: 0.1,
    zoomDelta: 1,
    scrollWheelZoom: true,
    minZoom: 3,
    maxZoom: 17,
    zoomControl: false,
  });
  for (const [name, z] of Object.entries({
    relief: 180,
    tiles: 220,
    borders: 330,
    placeNames: 340,
    firePerimeters: 385,
    scarPolygons: 400,
    ffePolygons:420,
    postal: 440,
    offices: 470,
    officeLabels: 475,
    live: 490,
  })) {
    const pane = map.createPane(name);
    pane.style.zIndex = z;
    if (
      [
        "relief",
        "tiles",
        "borders",
        "placeNames",
        "postal",
        "officeLabels",
      ].includes(name)
    )
      pane.style.pointerEvents = "none";
  }
  fitRegion();
  L.imageOverlay(
    "./assets/western_relief.webp",
    [
      [22, -140],
      [56, -84],
    ],
    {
      pane: "relief",
      interactive: false,
      attribution: "Terrain: Natural Earth",
    },
  ).addTo(map);
  selectBasemap(state.basemap, false);
  L.control.zoom({ position: "topright" }).addTo(map);
  L.control
    .scale({
      position: "bottomleft",
      imperial: true,
      metric: false,
      maxWidth: 70,
    })
    .addTo(map);
  officeGroup = L.layerGroup().addTo(map);
  historyGroup = L.layerGroup().addTo(map);
  fireGroup = L.layerGroup();
  ffeGroup = L.layerGroup();
  ffeRenderer=L.canvas({pane:"ffePolygons",padding:.25});
  fireRenderer = L.canvas({pane:"firePerimeters", padding:0.25});
  liveGroup = L.layerGroup().addTo(map);
  borderGroup = L.layerGroup().addTo(map);
  labelGroup = L.layerGroup().addTo(map);
  archiveRenderer = L.canvas({ pane: "scarPolygons", padding: 0.25 });
  $("map-reset").addEventListener("click", () => selectRegion("all"));
  for (const id of [
    "toggle-archive",
    "toggle-offices",
    "toggle-labels",
    "toggle-borders",
    "toggle-active",
  ])
    $(id).addEventListener("change", applyMapLayers);
  get("./assets/western_states.geojson")
    .then((r) => r.json())
    .then((states) => {
      L.geoJSON(states, {
        pane: "borders",
        style: { color: "#9ab8d4", opacity: 0.8, weight: 1.2, fill: false },
        interactive: false,
        attribution: "Boundaries: U.S. Census Bureau",
      }).addTo(borderGroup);
      for (const state of states.features) {
        L.tooltip({
          pane: "postal",
          permanent: true,
          direction: "center",
          className: "state-label",
          opacity: 1,
          interactive: false,
        })
          .setLatLng(state.properties.label)
          .setContent(el("span", state.properties.postal))
          .addTo(borderGroup);
      }
    })
    .catch(() => {
      $("toggle-borders").closest("label").title =
        "State boundaries unavailable";
    });
  $("toggle-places").addEventListener("change", () => {
    setLayer(
      map,
      placeLayer,
      state.basemap === "dark" && $("toggle-places").checked,
    );
  });
  const coordinates = (point) => {
    const lat = point.lat,
      lng = point.wrap().lng;
    $("map-position").textContent =
      Math.abs(lat).toFixed(2) +
      "°" +
      (lat < 0 ? "S" : "N") +
      " " +
      Math.abs(lng).toFixed(2) +
      "°" +
      (lng < 0 ? "W" : "E");
  };
  map.on("mousemove", (e) => coordinates(e.latlng));
  map.on("moveend", () => {
    renderOfficeLabels();
    coordinates(map.getCenter());
  });
  coordinates(map.getCenter());
  map.on("dragstart zoomstart", () => {
    if (!fittingRegion) regionViewPinned = false;
  });
  let fitFrame = 0;
  new ResizeObserver(() => {
    cancelAnimationFrame(fitFrame);
    fitFrame = requestAnimationFrame(() => {
      if (regionViewPinned && !document.querySelector(".workspace-grid").classList.contains("is-resizing")) fitRegion();
      else map.invalidateSize({pan:true,animate:false});
    });
  }).observe($("map"));
}
function renderOfficeLabels() {
  if (!map || !labelGroup) return;
  labelGroup.clearLayers();
  if (!$("toggle-labels").checked || !$("toggle-offices").checked) return;
  // Keep neighboring offices legible as the user changes region or zoom.
  const used = [];
  const size = map.getSize();
  for (const row of state.scopeRows) {
    const pos = map.latLngToContainerPoint([row.lat, row.lon]);
    if (
      pos.x < -24 ||
      pos.x > size.x + 24 ||
      pos.y < -15 ||
      pos.y > size.y + 15
    )
      continue;
    const d = tierFor(row.total_ffw).radius + 9;
    const offsets = [
      [0, -d],
      [0, d],
      [d + 8, 0],
      [-d - 8, 0],
      [d + 5, -d],
      [-d - 5, -d],
      [d + 5, d],
      [-d - 5, d],
    ];
    const offset = offsets.find(([dx, dy]) => {
      const x = pos.x + dx,
        y = pos.y + dy;
      return !used.some(
        (p) => Math.abs(p.x - x) < 29 && Math.abs(p.y - y) < 15,
      );
    });
    if (!offset) continue;
    used.push({ x: pos.x + offset[0], y: pos.y + offset[1] });
    L.tooltip({
      pane: "officeLabels",
      permanent: true,
      interactive: false,
      direction: "center",
      offset,
      className: "wfo-label",
      opacity: 1,
    })
      .setLatLng([row.lat, row.lon])
      .setContent(el("span", row.wfo))
      .addTo(labelGroup);
  }
}
function weatherDetails(event) {
  const entries = Object.entries(event.weather_evidence || {});
  if (!entries.length)
    return el("p", weatherTypes[weatherClass(event)].label, "weather-note");
  const box = el("details", null, "weather-evidence");
  const summary = el(
    "summary",
    entries.map(([key]) => weatherTypes[key].label).join(" + "),
  );
  summary.title = "Read the weather wording in the initial warning";
  box.append(summary);
  for (const quote of new Set(entries.map(([, text]) => text)))
    box.append(el("blockquote", quote));
  return box;
}
function polygonWeather(event) {
  if (Object.hasOwn(event.weather_evidence || {}, state.weather))
    return state.weather;
  return weatherClass(event);
}
function polygonColor(event) {
  return state.color === "weather"
    ? weatherTypes[polygonWeather(event)].color
    : seasonMapColor(seasonForMonth(event.month), state.basemap);
}
function renderPolygonLegend() {
  const key = $("weather-key");
  $("color-select").value = state.color;
  for (const season of seasons)
    $("season-" + season.id).parentElement.style.setProperty(
      "--swatch",
      seasonMapColor(season, state.basemap),
    );
  $("season-layers").classList.toggle(
    "neutral-season",
    state.color === "weather",
  );
  key.hidden = state.color !== "weather";
  key.replaceChildren();
  if (key.hidden) return;
  const used = new Set(
    state.scopeFeatures
      .filter((f) => f.geometry)
      .map((f) => polygonWeather(f.properties)),
  );
  for (const [name, type] of Object.entries(weatherTypes)) {
    if (!used.has(name)) continue;
    const item = el("span");
    item.style.setProperty("--swatch", type.color);
    item.append(el("i"), document.createTextNode(type.label));
    key.append(item);
  }
}
function applyColor() {
  renderPolygonLegend();
  for (const [uid, layer] of mapEvents) {
    const color = polygonColor(state.events.get(uid).properties);
    layer.setStyle({ color, fillColor: color });
  }
}
function buildMapLayers() {
  if (!map) return;
  officeGroup.clearLayers();
  historyGroup.clearLayers();
  mapEvents.clear();
  mapOffices.clear();
  regionLayers.clear();
  for (const region of regions) {
    regionLayers.set(region.name, {
      offices: L.layerGroup(),
      bounds: L.latLngBounds([]),
      seasons: new Map(seasons.map((season) => [season.id, L.layerGroup()])),
    });
  }
  for (const feature of [...state.filteredFeatures].reverse()) {
    if (!feature.geometry) continue;
    const p = feature.properties,
      group = regionLayers.get(p.region),
      season = seasonForMonth(p.month);
    if (!group || !season) continue;
    const color = polygonColor(p);
    const layer = L.geoJSON(feature, {
      pane: "scarPolygons",
      renderer: archiveRenderer,
      style: {
        pane: "scarPolygons",
        renderer: archiveRenderer,
        color,
        fillColor: color,
        opacity: 0.8,
        weight: 1.4,
        fillOpacity: 0.14,
        smoothFactor: 0.6,
      },
    });
    layer.bindPopup(
      () => {
        const box = popup(
          p.burn_scars.join(" / ") || "Burn name unspecified",
          p.wfo + " · " + dateText(p.issued_utc),
          [season.label + " issuance window", p.text_excerpt],
        );
        box.append(
          weatherDetails(p),
          el("p", ageText(p), "age-context"),
          ...ffePopupNotice(p),
          link("Open IEM event record", p.vtec_url),
        );
        return box;
      },
      { maxWidth: 320, maxHeight: 265 },
    );
    group.seasons.get(season.id).addLayer(layer);
    group.bounds.extend(layer.getBounds());
    mapEvents.set(p.event_uid, layer);
  }
  for (const r of state.filteredRows) {
    const group = regionLayers.get(r.region);
    if (!group) continue;
    const tier = tierFor(r.total_ffw);
    const marker = L.circleMarker([r.lat, r.lon], {
      pane: "offices",
      radius: tier.radius,
      color: "#f5faff",
      weight: 1.7,
      fillColor: tier.color,
      fillOpacity: 0.95,
      bubblingMouseEvents: false,
    });
    marker.bindTooltip(r.wfo + " · " + r.name, {
      direction: "top",
      offset: [0, -10],
    });
    marker.bindPopup(
      () =>
        popup(r.wfo + " · " + r.name, r.region, [
          fmt(r.total_ffw) + " verified warnings · " + tier.label + " activity",
          r.total_ffw ? "Peak season · " + r.peak_season : "",
          r.top_scars ? "Frequently named burns · " + r.top_scars : "",
          r.latest_issued_utc
            ? "Latest warning · " + dateText(r.latest_issued_utc)
            : "",
        ]),
      { maxWidth: 285, autoPan: false },
    );
    group.offices.addLayer(marker);
    group.bounds.extend(marker.getLatLng());
    mapOffices.set(r.wfo, marker);
  }
}
function applyMapLayers() {
  if (map) {
    for (const [region, group] of regionLayers) {
      const visible = inScope(region);
      setLayer(officeGroup, group.offices, visible);
      for (const [id, bucket] of group.seasons)
        setLayer(historyGroup, bucket, visible && $("season-" + id).checked);
    }
    checkLayer("toggle-archive", historyGroup);
    checkLayer("toggle-perimeters", fireGroup);
    checkLayer("toggle-ffe",ffeGroup);
    checkLayer("toggle-offices", officeGroup);
    checkLayer("toggle-active", liveGroup);
    checkLayer("toggle-borders", borderGroup);
    renderOfficeLabels();
  }
  if (!state.meta) return;
  const enabled = new Set(
    seasons.filter((s) => $("season-" + s.id).checked).flatMap((s) => s.months),
  );
  const mapped = state.scopeFeatures.filter((f) => f.geometry);
  const visible = $("toggle-archive").checked
    ? mapped.filter((f) => enabled.has(f.properties.month)).length
    : 0;
  const missing = state.scopeFeatures.length - mapped.length;
  $("mapped-count").textContent =
    fmt(visible) +
    " of " +
    fmt(mapped.length) +
    " polygons shown" +
    (missing ? " · " + fmt(missing) + " without geometry" : "");
}
function bringMapIntoView() {
  if (window.matchMedia("(max-width:800px)").matches)
    $("map-stage").scrollIntoView({
      block: "start",
      behavior: reduced.matches ? "instant" : "smooth",
    });
}
function focusOffice(code) {
  const marker = mapOffices.get(code);
  if (!marker) return;
  regionViewPinned = false;
  state.selected = code;
  renderTable();
  $("toggle-offices").checked = true;
  checkLayer("toggle-offices", officeGroup);
  renderOfficeLabels();
  bringMapIntoView();
  map.stop();
  map.flyTo(marker.getLatLng(), 7, {
    duration: 0.65,
    animate: !reduced.matches,
  });
  marker.openPopup();
}
function focusEvent(uid) {
  const layer = mapEvents.get(uid);
  if (!layer) return;
  regionViewPinned = false;
  $("toggle-archive").checked = true;
  const event = state.events.get(uid);
  $("season-" + seasonForMonth(event.properties.month).id).checked = true;
  applyMapLayers();
  bringMapIntoView();
  map.stop();
  map.fitBounds(layer.getBounds(), {
    padding: [35, 35],
    maxZoom: 11,
    animate: false,
  });
  layer.openPopup(layer.getBounds().getCenter());
}
const fold = (s) =>
  String(s ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
const statesFull = {
  AZ: "Arizona",
  NM: "New Mexico",
  CO: "Colorado",
  UT: "Utah",
  WY: "Wyoming",
  MT: "Montana",
  CA: "California",
  NV: "Nevada",
  WA: "Washington",
  OR: "Oregon",
  ID: "Idaho",
  TX: "Texas",
  NE: "Nebraska",
};
function shownRows() {
  const query = fold($("search").value.trim());
  return state.scopeRows
    .filter((r) => !query || state.names.get(r.wfo)?.includes(query))
    .sort((a, b) => {
      let n =
        state.sort === "total_ffw"
          ? a.total_ffw - b.total_ffw
          : String(a[state.sort]).localeCompare(String(b[state.sort]));
      return n * state.dir || a.wfo.localeCompare(b.wfo);
    });
}
function renderTable() {
  const rows = shownRows(),
    output = document.createDocumentFragment();
  for (const r of rows) {
    const tr = el("tr");
    tr.classList.toggle("selected", r.wfo === state.selected);
    const cell = el("td"),
      button = el("button", null, "wfo-button");
    button.type = "button";
    button.setAttribute(
      "aria-label",
      "Locate " + r.wfo + ", " + r.name + " on the map",
    );
    button.append(
      el("span", r.wfo, "wfo-code"),
      el("span", r.name.replace(/, [A-Z]{2}$/, ""), "office-city"),
    );
    cell.append(button);
    const peak = el(
      "td",
      r.peak_season.includes(" / ")
        ? r.peak_season.split(" / ")[0] +
            " +" +
            (r.peak_season.split(" / ").length - 1)
        : r.peak_season,
    );
    peak.title = r.peak_season;
    tr.append(cell, el("td", r.state), el("td", fmt(r.total_ffw)), peak);
    tr.addEventListener("click", () => focusOffice(r.wfo));
    output.append(tr);
  }
  $("office-rows").replaceChildren(output);
  $("no-offices").hidden = !!rows.length;
  $("office-count").textContent =
    rows.length + " of " + state.scopeRows.length + " offices";
  document.querySelectorAll("[data-sort]").forEach((b) => {
    const th = b.closest("th");
    if (b.dataset.sort === state.sort)
      th.setAttribute("aria-sort", state.dir > 0 ? "ascending" : "descending");
    else th.removeAttribute("aria-sort");
  });
  $("export-csv").disabled = !rows.length;
  $("export-geo").disabled = !rows.length;
}
const defaultView = (region) => (region === "all" ? "wfo" : "heat");
function readPageSettings() {
  const params = new URLSearchParams(location.search);
  const region =
    regions.find((r) => r.id === params.get("region"))?.id || "all";
  const view = params.get("view");
  const basemap = params.get("basemap");
  const weather = params.get("weather");
  return {
    region,
    weather: Object.hasOwn(weatherTypes, weather) ? weather : "all",
    color: params.get("color") === "weather" ? "weather" : "season",
    heat: params.get("heat") === "year" ? "year" : "month",
    view: ["wfo", "heat", "recent", "age", "ffe"].includes(view) ? view : defaultView(region),
    basemap: Object.hasOwn(sources, basemap) ? basemap : "dark",
    ...dateSettings(params), scar:(params.get("scar") || "").slice(0,150),
    perimeters:params.get("perimeters")==="1"?"1":"",
    ffeLayer:params.get("ffeLayer")==="1"?"1":"",
  };
}
function writePageSettings() {
  if (!["https:", "http:"].includes(location.protocol)) return;
  const url = new URL(location.href);
  for (const [key, fallback] of [
    ["region", "all"],
    ["from", ""], ["to", ""], ["scar", ""], ["perimeters", ""], ["ffeLayer",""],
    ["heat", "month"],
    ["weather", "all"],
    ["color", "season"],
    ["basemap", "dark"],
    ["view", defaultView(state.region)],
  ]) {
    if (state[key] === fallback) url.searchParams.delete(key);
    else url.searchParams.set(key, state[key]);
  }
  if (url.href !== location.href) history.pushState(null, "", url);
}
function selectRegion(id, writeUrl = true) {
  if (id !== "all" && !regions.some((r) => r.id === id)) return;
  state.region = id;
  state.selected = null;
  state.limit = 16;
  $("search").value = "";
  if (writeUrl) writePageSettings();
  map?.closePopup();
  refreshScope();
  fitRegion();
}
function prepareWeatherArchive() {
  const features = state.geo?.features || [];
  state.filteredFeatures = features.filter(f => matchesWeather(f.properties,state.weather) && matchesArchive(f.properties,state));
  state.filteredRows =
    state.weather === "all" && !state.from && !state.to && !state.scar
      ? state.rows
      : officeRowsForFeatures(
          state.rows,
          state.filteredFeatures,
          state.years,
          months,
        );
  const names = new Map(state.rows.map((r) => [r.wfo, new Set()]));
  for (const { properties: p } of state.filteredFeatures)
    for (const scar of p.burn_scars) names.get(p.wfo)?.add(scar);
  state.names = new Map(
    state.rows.map((r) => [
      r.wfo,
      fold(
        [
          r.wfo,
          r.name,
          r.state,
          statesFull[r.state],
          r.region,
          ...names.get(r.wfo),
        ].join(" "),
      ),
    ]),
  );
}
function renderWeatherChoices() {
  const select = $("weather-filter");
  const counts = { all: 0 };
  for (const { properties: p } of state.geo?.features || []) {
    if (!inScope(p.region) || !matchesArchive(p,state)) continue;
    counts.all++;
    const keys = new Set([
      weatherClass(p),
      ...Object.keys(p.weather_evidence || {}),
    ]);
    for (const key of keys) counts[key] = (counts[key] || 0) + 1;
  }
  const choices = [
    ["all", "All weather setups"],
    ...Object.entries(weatherTypes)
      .filter(
        ([key]) => key !== "pending" || counts.pending || state.weather === key,
      )
      .map(([key, type]) => [key, type.label]),
  ];
  select.replaceChildren(
    ...choices.map(([key, label]) => {
      const option = el(
        "option",
        state.meta ? label + " (" + fmt(counts[key] || 0) + ")" : label,
      );
      option.value = key;
      return option;
    }),
  );
  select.value = state.weather;
  $("weather-source").textContent =
    state.meta && state.weather !== "all" && !counts[state.weather]
      ? "No initial FFW in this region matches this setup."
      : "Matches terms in the initial FFW.";
}
function refreshScope() {
  state.scopeRows = state.filteredRows
    .filter((r) => inScope(r.region))
    .sort((a, b) => b.total_ffw - a.total_ffw || a.wfo.localeCompare(b.wfo));
  state.scopeFeatures = state.filteredFeatures.filter((f) =>
    inScope(f.properties.region),
  );
  for (const button of document.querySelectorAll("[data-region]")) {
    const key = button.dataset.region,
      region = regions.find((r) => r.id === key);
    button.setAttribute("aria-pressed", key === state.region);
    if (region) button.title = region.states;
    if (state.meta)
      button.querySelector(".region-count").textContent = region
        ? state.rows.filter((r) => r.region === region.name).length
        : state.rows.length;
  }
  if (state.meta) {
    $("stat-total").textContent = fmt(state.scopeFeatures.length);
    $("stat-offices").textContent = state.scopeRows.length;
    $("stat-hotspots").textContent = state.scopeRows.filter(
      (r) => r.total_ffw >= hotspotMinimum,
    ).length;
  }
  renderWeatherChoices();
  renderArchiveFilters();
  renderFireLayer();
  renderFFELayer();
  renderPolygonLegend();
  applyMapLayers();
  renderTable();
  if (!$("panel-heat").hidden) renderHeat();
  if (!$("panel-recent").hidden) renderFeed();
  if (!$("panel-age").hidden) renderAges();
  if (!$("panel-ffe").hidden) renderFFE();
  if (lastPoll || lastLiveFailed) showActive(lastAlerts, lastLiveFailed);
}
function setupLegend() {
  for (const t of tiers) {
    const item = el("span");
    item.style.setProperty("--swatch", t.color);
    item.append(
      el("i"),
      document.createTextNode(t.label + " (" + t.range + ")"),
    );
    $("office-tiers").append(item);
  }
  $("season-layers").append(el("span", "Issuance month"));
  for (const s of seasons) {
    const label = el("label"),
      input = el("input");
    input.type = "checkbox";
    input.id = "season-" + s.id;
    input.checked = true;
    input.setAttribute("aria-label", "Show " + s.label + " archived polygons");
    label.title = "Toggle " + s.label + " warning polygons";
    label.append(input, el("i"), document.createTextNode(s.label));
    input.addEventListener("change", applyMapLayers);
    $("season-layers").append(label);
  }
  const liveLabel = el("label", null, "live-key"),
    liveInput = el("input");
  liveInput.type = "checkbox";
  liveInput.id = "toggle-active";
  liveInput.checked = true;
  liveInput.setAttribute("aria-label", "Show active NWS warnings");
  liveLabel.style.setProperty("--swatch", "#ff655f");
  liveLabel.append(liveInput, el("i"), document.createTextNode("Live NWS"));
  $("season-layers").append(liveLabel);
}
const percent = (value) =>
  value > 0 && value < 0.1 ? "<0.1%" : Number(value.toFixed(1)) + "%";
function heatSection(body, label, columns, kind = "") {
  const row = body.insertRow(),
    header = el("th");
  row.className = "section-label " + kind;
  header.colSpan = columns + 1;
  header.append(el("span", label));
  row.append(header);
}
function heatDataRow(body, rowData, options) {
  const { label, code, city, select, isTotal, columns, monthly } = options;
  const tr = body.insertRow(),
    heading = el("th");
  heading.scope = "row";
  if (isTotal) tr.className = "total-row";
  const name = el(select ? "button" : "span");
  if (select) {
    name.type = "button";
    name.addEventListener("click", select);
    name.title = code ? "Locate " + label + " on the map" : "View " + label;
    name.setAttribute("aria-label", name.title);
  }
  if (code) name.append(el("strong", code), el("span", city, "office-short"));
  else name.textContent = label;
  heading.append(name);
  tr.append(heading);
  columns.forEach((col, i) => {
    const n = monthly ? rowData.monthly[i] : rowData.yearly[col] || 0;
    const share = rowData.total_ffw ? (100 * n) / rowData.total_ffw : 0;
    const td = tr.insertCell();
    const value = el(
      "button",
      state.asShare ? (rowData.total_ffw ? percent(share) : "—") : fmt(n),
      "heat-value band-" + heatBand(n, share, state.asShare),
    );
    value.type = "button";
    value.tabIndex = -1;
    value.dataset.col = String(i);
    value.dataset.scope = code || options.scope || "all";
    value.dataset.period = monthly ? i + 1 : col;
    value.dataset.heading = label + " · " + col;
    value.dataset.detail =
      fmt(n) +
      (n === 1 ? " warning" : " warnings") +
      " · " +
      percent(share) +
      " of " +
      fmt(rowData.total_ffw) +
      " archived";
    if (!rowData.total_ffw)
      value.dataset.detail =
        "0 qualifying warnings for this selection. A percentage is unavailable.";
    if (monthly) value.dataset.detail += " · " + seasonForMonth(i + 1).label;
    value.setAttribute(
      "aria-label",
      value.dataset.heading + ". " + value.dataset.detail,
    );
    td.append(value);
  });
}
let pinnedHeatCell = null;
function releaseHeatCell() {
  pinnedHeatCell = null;
  $("heat-unpin").hidden = true;
  $("heat-example").parentElement.hidden = $("heat-example").hidden;
}
function showHeatCell(button) {
  const table = $("heat-table");
  const previous = table.querySelector(".heat-value.picked");
  if (previous === button) return;
  previous?.classList.remove("picked");
  button.classList.add("picked");
  $("heat-detail-title").textContent = button.dataset.heading;
  $("heat-detail-body").textContent = button.dataset.detail;
  const { latest, context } = describeHeatPeriod(
    state.scopeFeatures,
    button.dataset.scope,
    state.heat === "month",
    Number(button.dataset.period),
    months,
  );
  const weather = $("heat-weather"),
    example = $("heat-example");
  weather.textContent = context;
  weather.hidden = !context;
  example.hidden = !latest;
  if (latest) {
    example.href = latest.vtec_url;
    example.textContent =
      "Latest warning · " +
      latest.wfo +
      " · " +
      dateFmt.format(new Date(latest.issued_utc));
  } else example.removeAttribute("href");
  example.parentElement.hidden = !latest && !pinnedHeatCell;
}
function updateYearCoverage() {
  const coverage = $("year-coverage");
  coverage.hidden = !state.meta;
  if (!coverage.hidden)
    coverage.textContent =
      "Selection: " + selectionPeriod() + " · Archive: " +
      state.meta.archive_start + "–" + state.meta.checked_through_utc.slice(0,10) +
      " · 0 = no qualifying warning.";
}
function renderHeat() {
  const monthly = state.heat === "month",
    columns = monthly ? months : selectedYears();
  $("heat-month").setAttribute("aria-pressed", monthly);
  $("heat-year").setAttribute("aria-pressed", !monthly);
  updateYearCoverage();
  $("unit-count").setAttribute("aria-pressed", !state.asShare);
  $("unit-share").setAttribute("aria-pressed", state.asShare);
  const labels = state.asShare
    ? ["0", "<5", "5–<10", "10–<20", "20–<30", "≥30"]
    : ["0", "1–4", "5–14", "15–29", "30–59", "60+"];
  const ramp = $("heat-ramp");
  ramp.replaceChildren();
  labels.forEach((label, i) => {
    const swatch = el("span", label, "band-" + i);
    swatch.title = state.asShare
      ? "Share of the row’s selected warnings (%)"
      : "Verified warning count";
    ramp.append(swatch);
  });
  if (!state.meta || !columns.length) { $("heat-table").replaceChildren(el("p","No archive years in this selection.","empty")); return; }
  releaseHeatCell();
  $("heat-weather").hidden = true;
  $("heat-example").hidden = true;
  $("heat-example").parentElement.hidden = true;
  const total = aggregate(state.scopeRows, state.years);
  const extent = selectionPeriod();
  $("annual-range").textContent = selectedYears().length ? selectedYears()[0] + "–" + selectedYears().at(-1) : "No years";
  $("heat-detail-title").textContent = monthly
    ? "Seasonal heat map · " + extent
    : "Annual heat map · " + extent;
  $("heat-detail-body").textContent = monthly
    ? "Hover or select a cell for its share, seasonal weather context and latest warning. Click to pin."
    : "Explore each year’s warning share and busiest months. Click to pin. The current year is partial.";
  for (const id of ["summer", "cool"]) {
    const season = seasons.find((s) => s.id === id);
    const windowCount = (row) =>
      season.months.reduce((sum, month) => sum + row.monthly[month - 1], 0);
    const n = windowCount(total);
    const lead = $(id + "-leaders");
    lead.replaceChildren();
    if (n) {
      const high = Math.max(...state.scopeRows.map(windowCount));
      lead.append(document.createTextNode("Leading WFO · "));
      for (const office of state.scopeRows.filter(
        (row) => windowCount(row) === high,
      )) {
        const button = el("button", office.wfo + " (" + fmt(high) + ")");
        button.type = "button";
        button.title = "Locate " + office.name;
        button.addEventListener("click", () => focusOffice(office.wfo));
        lead.append(button);
      }
    }
    $(id + "-share").textContent =
      fmt(n) +
      " warnings · " +
      percent(total.total_ffw ? (100 * n) / total.total_ffw : 0);
  }
  const t = el("table", null, "heat");
  t.setAttribute(
    "aria-label",
    monthly
      ? "Warnings by region, office and month"
      : "Warnings by region, office and year",
  );
  const head = t.createTHead().insertRow();
  for (const c of ["Subregion / WFO", ...columns]) {
    const h = el("th", String(c));
    h.scope = "col";
    head.append(h);
  }
  const body = t.createTBody();
  heatSection(body, "Regional totals · " + extent, columns.length);
  for (const region of regions.filter((r) => inScope(r.name))) {
    const rows = state.scopeRows.filter((r) => r.region === region.name);
    heatDataRow(body, aggregate(rows, state.years), {
      label: region.short,
      scope: region.name,
      select: () => selectRegion(region.id),
      columns,
      monthly,
    });
  }
  if (state.region === "all")
    heatDataRow(body, total, {
      label: "All western WFOs",
      isTotal: true,
      columns,
      monthly,
    });
  const hotspots = state.scopeRows.filter((r) => r.total_ffw >= hotspotMinimum);
  const others = state.scopeRows.filter((r) => r.total_ffw < hotspotMinimum);
  for (const group of [
    {
      rows: hotspots,
      label: "Signature hotspots · ≥30 warnings",
      kind: "offices-section",
    },
    {
      rows: others,
      label: "Other forecast offices · <30 warnings",
      kind: "other-section",
    },
  ]) {
    if (!group.rows.length) continue;
    heatSection(body, group.label, columns.length, group.kind);
    for (const r of group.rows) {
      const city = r.name.replace(/, [A-Z]{2}$/, "");
      heatDataRow(body, r, {
        label: r.wfo + " · " + city,
        code: r.wfo,
        city,
        select: () => focusOffice(r.wfo),
        columns,
        monthly,
      });
    }
  }
  $("heat-table").replaceChildren(t);
  const latest = state.scopeFeatures[0]?.properties;
  const scope = selectedRegion()?.name || "all";
  const period = monthly ? latest?.month : latest?.year;
  const initial =
    t.querySelector(
      '.heat-value[data-scope="' + scope + '"][data-period="' + period + '"]',
    ) || t.querySelector(".heat-value");
  if (initial) {
    initial.tabIndex = 0;
    showHeatCell(initial);
  }
}
function renderFeed() {
  const rows = state.scopeFeatures,
    out = document.createDocumentFragment();
  for (const f of rows.slice(0, state.limit)) {
    const p = f.properties,
      card = el("article", null, "feed-event"),
      head = el("div", null, "event-head");
    const tm = el("time", dateText(p.issued_utc));
    tm.dateTime = p.issued_utc;
    head.append(
      el("span", p.wfo + " · " + String(p.etn).padStart(4, "0"), "wfo-code"),
      tm,
    );
    const title = el(
        "span",
        p.burn_scars.join(" / ") || "Burn name unspecified",
        "event-title",
      ),
      bottom = el("div", null, "feed-meta");
    const focus = el("button", "Locate on map", "event-map");
    focus.type = "button";
    focus.addEventListener("click", () => focusEvent(p.event_uid));
    bottom.append(
      f.geometry ? focus : el("span", "Polygon unavailable"),
      link("IEM event record", p.vtec_url),
    );
    card.append(head, title, weatherDetails(p), el("p",ageText(p),"age-context"), ...ffePopupNotice(p), bottom);
    out.append(card);
  }
  if (!rows.length)
    out.append(el("p", "No archived warnings match this selection.", "empty"));
  $("recent-feed").replaceChildren(out);
  $("feed-count").textContent =
    "Showing " + Math.min(state.limit, rows.length) + " of " + fmt(rows.length);
  $("feed-more").hidden = state.limit >= rows.length;
}
function tabView(name, writeUrl = true) {
  state.view = name;
  if (name==="ffe" && writeUrl) setFFEVisible(true,false);
  if (writeUrl) writePageSettings();
  document.querySelectorAll("[role=tab]").forEach((b) => {
    const on = b.dataset.view === name;
    b.setAttribute("aria-selected", on);
    b.tabIndex = on ? 0 : -1;
    $("panel-" + b.dataset.view).hidden = !on;
  });
  if (name === "heat") renderHeat();
  if (name === "recent") renderFeed();
  if (name === "age") renderAges();
  if (name === "ffe") renderFFE();
}
function downloadFile(name, bytes, type) {
  const u = URL.createObjectURL(new Blob([bytes], { type })),
    a = el("a");
  a.href = u;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(u), 2000);
}
function archiveFilename(suffix) {
  return [
    "burn-scar",
    state.region,
    ...(state.weather === "all" ? [] : [state.weather]),
    ...(state.from || state.to ? [state.from || "start",state.to || "latest"] : []),
    ...(state.scar ? [state.scar.replace(/[^a-z0-9]+/gi,"-").slice(0,64)] : []),
    suffix,
  ].join("-");
}
function exportCsv() {
  const years = selectedYears(),
    columns = [
      "wfo",
      "name",
      "state",
      "region",
      "weather_setup_filter",
      "from_utc_date", "through_utc_date", "burn_scar_name_filter",
      "total_ffw",
      "peak_season",
      "top_scars",
      "latest_issued_utc",
      ...months,
      ...years,
    ];
  const lines = [
    columns,
    ...shownRows().map((r) => [
      r.wfo,
      r.name,
      r.state,
      r.region,
      state.weather === "all"
        ? "All weather setups"
        : weatherTypes[state.weather].label,
      state.from, state.to, state.scar,
      r.total_ffw,
      r.peak_season,
      r.top_scars,
      r.latest_issued_utc,
      ...r.monthly,
      ...years.map((y) => r.yearly[y]),
    ]),
  ];
  const csv = lines
    .map((row) =>
      row
        .map((v) => '"' + String(v ?? "").replaceAll('"', '""') + '"')
        .join(","),
    )
    .join("\r\n");
  downloadFile(
    archiveFilename("wfo-summary.csv"),
    "\ufeff" + csv + "\r\n",
    "text/csv;charset=utf-8",
  );
}
async function archiveSnapshot() {
  const v = "?v=" + Date.now();
  const [summary, metadata] = await Promise.all([
    get("./data/wfo_summary.json" + v).then((r) => r.json()),
    get("./data/metadata.json" + v).then((r) => r.json()),
  ]);
  if (
    !metadata.full_backfill_utc ||
    metadata.geojson_sha256 !== summary.geojson_sha256
  )
    throw new Error("Archive versions differ");
  if (state.geo && state.meta?.geojson_sha256 === metadata.geojson_sha256)
    return { summary, metadata, geo: state.geo };
  const payload = await get("./data/burn_scar_polygons.geojson" + v).then((r) =>
    r.arrayBuffer(),
  );
  if (crypto.subtle) {
    const hash = await crypto.subtle.digest("SHA-256", payload);
    const digest = Array.from(new Uint8Array(hash), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
    if (digest !== metadata.geojson_sha256)
      throw new Error("Archive snapshot incomplete");
  }
  const geo = JSON.parse(new TextDecoder().decode(payload));
  if (
    geo.type !== "FeatureCollection" ||
    !Array.isArray(geo.features) ||
    summary.wfos?.length !== 33 ||
    geo.features.length !== summary.total_verified_events
  )
    throw new Error("Invalid archive");
  return { summary, metadata, geo };
}
async function loadArchive() {
  if (archiveBusy) return;
  archiveBusy = true;
  try {
    let data;
    try {
      data = await archiveSnapshot();
    } catch {
      data = await archiveSnapshot();
    }
    const { summary, metadata, geo } = data;
    const changed = state.meta?.geojson_sha256 !== metadata.geojson_sha256;
    const firstYear = Number(metadata.archive_start.slice(0, 4));
    const lastYear = Number(metadata.checked_through_utc.slice(0, 4));
    const refreshAnalysis = changed || state.years.at(-1) !== lastYear;
    state.meta = metadata;
    if (refreshAnalysis) {
      state.years = Array.from(
        { length: lastYear - firstYear + 1 },
        (_, i) => firstYear + i,
      );
      state.rows = summary.wfos.map((r) => ({
        ...r,
        region: officeRegions.get(r.wfo) || r.region,
      }));
      state.geo = geo;
      state.events = new Map(
        geo.features.map((f) => {
          const p = f.properties;
          p.region = officeRegions.get(p.wfo) || p.region;
          return [p.event_uid, f];
        }),
      );
      prepareWeatherArchive();
      populateScarNames();
    }
    const range = firstYear + "–" + lastYear;
    $("stat-range").textContent = range;
    $("legend-years").textContent = legendPeriod();
    $("last-sync-badge").dateTime = metadata.checked_through_utc;
    $("last-sync-badge").textContent = dateText(metadata.checked_through_utc);
    const stale =
      Date.now() - Date.parse(metadata.checked_through_utc) > ARCHIVE_DELAY_MS;
    $("last-sync-badge").closest(".stamp").classList.toggle("stale", stale);
    $("archive-status").dataset.state = stale ? "stale" : "ready";
    $("archive-status").querySelector("span").textContent = stale
      ? "Archive delayed"
      : "Archive ready";
    notifyArchive(
      stale
        ? "The last IEM archive check was over 75 minutes ago. NWS alerts refresh independently."
        : "",
    );
    const firstLoad = !archiveInitialized;
    archiveInitialized = true;
    if (refreshAnalysis) {
      buildMapLayers();
      refreshScope();
    } else if (state.view === "heat" && state.heat === "year") {
      // The cutoff can advance without a change to the warning set.
      updateYearCoverage();
    }
    if (firstLoad) {
      if (state.scar && state.scopeFeatures.some(f=>f.geometry)) fitSelectedWarnings();
      else fitRegion();
    }
    loadFireContext();
    loadFFEContext();
    await pollActive();
  } catch {
    notifyArchive(
      state.meta
        ? "Archive refresh unavailable. Showing the last loaded archive."
        : "Archive unavailable. Please retry or open the IEM archive.",
    );
    if (!state.meta) $("last-sync-badge").textContent = "Unavailable";
    $("archive-status").dataset.state = "error";
    $("archive-status").querySelector("span").textContent = state.meta
      ? "Cached archive"
      : "Archive unavailable";
  } finally {
    archiveBusy = false;
  }
}
function showActive(alerts, failed = false) {
  const now = Date.now();
  lastLiveFailed = failed;
  lastAlerts = alerts.filter((a) => a.ends > now);
  const inRegion = lastAlerts.filter(
    (a) => !officeRegions.has(a.office) || inScope(officeRegions.get(a.office)),
  );
  const elsewhere = lastAlerts.length - inRegion.length;
  const count = $("stat-active"),
    status = $("active-status"),
    banner = $("active-banner");
  banner.replaceChildren();
  count.className = failed ? "" : inRegion.length ? "live-hot" : "live-ok";
  count.textContent = failed ? "—" : String(inRegion.length);
  const stamp = lastPoll
    ? new Date(lastPoll).toISOString().slice(11, 16) + " UTC"
    : "";
  status.textContent = failed
    ? stamp
      ? "Unavailable · last check " + stamp
      : "NWS feed unavailable"
    : "NWS checked " + stamp;
  banner.hidden = !lastAlerts.length && !failed;
  banner.classList.toggle("hot", !!lastAlerts.length);
  if (failed)
    banner.append(
      el(
        "span",
        inRegion.length
          ? "NWS refresh unavailable. Previously reported alerts · "
          : "NWS live status unavailable. ",
      ),
    );
  let openWarning;
  liveGroup?.eachLayer((layer) => {
    if (layer.isPopupOpen()) openWarning = layer.options.warningKey;
  });
  liveGroup?.clearLayers();
  if (inRegion.length) {
    banner.append(
      el(
        "strong",
        inRegion.length +
          " active burn-scar warning" +
          (inRegion.length === 1 ? "" : "s") +
          " ",
      ),
    );
    inRegion.forEach((a, i) => {
      let layer;
      if (map && a.geometry) {
        if (!activeRenderer) activeRenderer = L.svg({ pane: "live" });
        layer = L.geoJSON(a.geometry, {
          pane: "live",
          warningKey: a.key,
          style: {
            pane: "live",
            renderer: activeRenderer,
            color: "#ff655f",
            fillColor: "#ff5753",
            fillOpacity: 0.3,
            weight: 3,
            className: "live-polygon",
          },
        });
        layer
          .bindPopup(() => {
            const box = popup(a.office + " · Active FFW", a.label, [
              "Expires " + dateText(a.ends),
            ]);
            if (a.url) box.append(link("NWS alert", a.url));
            return box;
          })
          .addTo(liveGroup);
        if (a.key === openWarning) layer.openPopup();
      }
      if (i) banner.append(document.createTextNode(" · "));
      if (layer) {
        const b = el("button", a.office);
        b.title = a.label;
        b.onclick = () => {
          bringMapIntoView();
          $("toggle-active").checked = true;
          checkLayer("toggle-active", liveGroup);
          map.fitBounds(layer.getBounds(), { padding: [30, 30], maxZoom: 10 });
          layer.openPopup();
        };
        banner.append(b);
      } else
        banner.append(
          link(
            a.office + " (no polygon)",
            a.url || "https://www.weather.gov/alerts",
          ),
        );
    });
  } else if (failed)
    banner.append(
      link("Check official alerts", "https://www.weather.gov/alerts"),
    );
  if (elsewhere) {
    if (inRegion.length || failed)
      banner.append(document.createTextNode(" · "));
    const button = el(
      "button",
      elsewhere +
        (failed ? " previously reported" : " active") +
        " elsewhere · Show all regions",
    );
    button.type = "button";
    button.addEventListener("click", () => selectRegion("all"));
    banner.append(button);
  }
}
async function pollActive() {
  if (activeBusy) return;
  activeBusy = true;
  try {
    const collected = [],
      seen = new Set();
    let url =
      "https://api.weather.gov/alerts/active?event=Flash%20Flood%20Warning";
    while (url) {
      if (seen.has(url)) throw new Error("Repeated page");
      seen.add(url);
      const page = await (await get(url, 14500)).json();
      if (!Array.isArray(page.features)) throw new Error("Invalid alert data");
      collected.push(...page.features);
      url = page.pagination?.next || null;
      if (url && new URL(url).origin !== "https://api.weather.gov")
        throw new Error("Invalid alert source");
    }
    const alerts = qualifyingAlerts(collected, officeIds, state.events);
    lastPoll = Date.now();
    showActive(alerts);
  } catch {
    showActive(lastAlerts, true);
  } finally {
    activeBusy = false;
  }
}

function dateSettings(params) {
  const from=validDate(params.get("from")), to=validDate(params.get("to"));
  return from && to && from>to ? {from:"",to:""} : {from,to};
}
function selectedYears() {
  return state.years.filter(y=>(!state.from||y>=Number(state.from.slice(0,4))) && (!state.to||y<=Number(state.to.slice(0,4))));
}
function legendPeriod() {
  if (state.from && state.from===state.to) return state.from;
  if (state.from || state.to) {const y=selectedYears();return y.length?(y[0]===y.at(-1)?String(y[0]):y[0]+"–"+y.at(-1))+" · filtered":"No years";}
  return state.years[0]+"–"+state.years.at(-1);
}
function selectionPeriod() {
  return (state.from || state.meta?.archive_start || "Archive start") + " – " + (state.to || state.meta?.checked_through_utc?.slice(0,10) || "Latest") + " UTC";
}
function syncArchiveInputs() {
  $("archive-from").value=state.from; $("archive-to").value=state.to; $("scar-search").value=state.scar;
  $("archive-to").setCustomValidity("");
}
function applyArchiveInputs() {
  const from=$("archive-from").value, to=$("archive-to").value;
  if (from && to && from>to) {
    $("archive-to").setCustomValidity("End date must be on or after start date.");
    $("archive-to").reportValidity(); return;
  }
  $("archive-to").setCustomValidity("");
  Object.assign(state,{from:validDate(from),to:validDate(to),scar:$("scar-search").value.trim().slice(0,150),limit:16,selected:null});
  $("search").value="";
  prepareWeatherArchive(); buildMapLayers(); map?.closePopup(); refreshScope();writePageSettings();
  if (state.scar && state.scopeFeatures.length) fitSelectedWarnings();
}
function populateScarNames() {
  const counts=new Map();
  for(const {properties:p} of state.geo?.features||[]) for(const n of p.burn_scars||[]) counts.set(n,(counts.get(n)||0)+1);
  $("scar-options").replaceChildren(...[...counts].sort((a,b)=>a[0].localeCompare(b[0])).map(([name,n])=>{
    const o=el("option");o.value=name;o.label=fmt(n)+" warnings";return o;
  }));
}
function setupWorkspaceDivider() {
  const grid = document.querySelector(".workspace-grid");
  const divider = $("workspace-divider");
  if (!grid || !divider) return;
  const desktop = window.matchMedia("(min-width:801px)");
  const storageKey = "burn-scar-tracker-map-split";
  const defaultSplit = 56;
  let preferred = defaultSplit, pointer = null;
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved !== null && Number.isFinite(Number(saved)))
      preferred = Math.max(35, Math.min(70, Number(saved)));
  } catch {}
  const limits = () => {
    const width = grid.getBoundingClientRect().width;
    return [Math.max(35, 350 / width * 100), Math.min(70, (width - 400) / width * 100)];
  };
  const apply = () => { grid.style.setProperty("--map-split", preferred + "%"); };
  const syncAria = () => {
    if (!desktop.matches) return;
    const [min, max] = limits();
    const now = $("map-panel").getBoundingClientRect().width / grid.getBoundingClientRect().width * 100;
    divider.setAttribute("aria-valuemin", String(Math.floor(min)));
    divider.setAttribute("aria-valuemax", String(Math.ceil(max)));
    divider.setAttribute("aria-valuenow", String(Math.round(now)));
    divider.setAttribute("aria-valuetext", Math.round(now) + "% map width");
  };
  const setSplit = (value, save = false) => {
    if (!desktop.matches) return;
    const [min, max] = limits();
    preferred = Math.max(min, Math.min(max, value));
    apply();
    syncAria();
    if (save) persist();
  };
  const persist = () => {
    try { localStorage.setItem(storageKey, String(preferred)); } catch {}
  };
  const finishDrag = () => {
    if (pointer === null) return;
    const id = pointer;
    pointer = null;
    grid.classList.remove("is-resizing");
    if (divider.hasPointerCapture(id)) divider.releasePointerCapture(id);
    persist();
    if (map) {
      if (regionViewPinned) fitRegion();
      else map.invalidateSize({pan:true,animate:false});
    }
    syncAria();
  };
  const reset = () => {
    preferred = defaultSplit;
    apply();
    syncAria();
    persist();
  };
  divider.addEventListener("pointerdown", e => {
    if (!desktop.matches || e.button !== 0 || pointer !== null) return;
    e.preventDefault();
    divider.focus({preventScroll:true});
    pointer = e.pointerId;
    grid.classList.add("is-resizing");
    divider.setPointerCapture(pointer);
  });
  divider.addEventListener("pointermove", e => {
    if (e.pointerId !== pointer) return;
    const rect = grid.getBoundingClientRect();
    setSplit((e.clientX - rect.left - divider.offsetWidth / 2) / rect.width * 100);
  });
  for (const event of ["pointerup", "pointercancel", "lostpointercapture"])
    divider.addEventListener(event, e => { if (e.pointerId === pointer) finishDrag(); });
  divider.addEventListener("dblclick", reset);
  divider.addEventListener("keydown", e => {
    if (!desktop.matches) return;
    const current = $("map-panel").getBoundingClientRect().width / grid.getBoundingClientRect().width * 100;
    const [min, max] = limits();
    const step = e.shiftKey ? 5 : 2;
    if (e.key === "ArrowLeft") setSplit(current - step, true);
    else if (e.key === "ArrowRight") setSplit(current + step, true);
    else if (e.key === "Home") setSplit(min, true);
    else if (e.key === "End") setSplit(max, true);
    else if (e.key === "Enter") reset();
    else return;
    e.preventDefault();
  });
  desktop.addEventListener("change", () => { if (!desktop.matches) finishDrag(); syncAria(); });
  new ResizeObserver(syncAria).observe(grid);
  apply();
  syncAria();
}
function updateWorkspaceStart() {
  const grid=document.querySelector(".workspace-grid");
  if(!grid)return;
  const top=Math.round(grid.getBoundingClientRect().top+window.scrollY);
  if(top>=0&&top<3000)document.documentElement.style.setProperty("--workspace-start",top+"px");
}
function renderArchiveFilters() {
  if(state.meta) $("legend-years").textContent=legendPeriod();
  $("selection-status").textContent=state.meta?fmt(state.scopeFeatures.length)+(state.scopeFeatures.length===1?" selected warning · ":" selected warnings · ")+selectionPeriod()+(state.scar?" · "+state.scar:""):"Loading archive…";
  $("fit-selection").disabled=!state.scopeFeatures.some(f=>f.geometry);
}
function fitSelectedWarnings() {
  if(!map) return;
  // With no archive filters, the results are the complete selected region.
  // Reuse its exact established geographic preset rather than recentering it.
  if (state.weather === "all" && !state.from && !state.to && !state.scar) {
    bringMapIntoView();
    fitRegion();
    return;
  }
  const b=L.latLngBounds([]);
  for(const f of state.scopeFeatures) {const l=mapEvents.get(f.properties.event_uid); if(l) b.extend(l.getBounds());}
  if(!b.isValid()) return;
  regionViewPinned=false;
  bringMapIntoView();
  if (map._animatingZoom) {
    if (!pendingSelectionFit) {
      pendingSelectionFit = true;
      map.once("zoomend", () => {
        pendingSelectionFit = false;
        if (!regionViewPinned) requestAnimationFrame(fitSelectedWarnings);
      });
    }
    return;
  }
  map.invalidateSize({pan:true,animate:false});
  const broadWesternSelection = state.region === "all" &&
    (b.getEast() - b.getWest() >= 12 || b.getNorth() - b.getSouth() >= 10);
  fitWorkspaceBounds(b, 11, broadWesternSelection);
}
function ageText(p) {
  const matches=warningMatches(p,state.fireContext);
  if(matches.length) return matches.map(m=>m.name+" · "+fmt(m.age_days)+" days since "+(m.source==="MTBS"?"ignition":"discovery")).join(" / ")+(state.fireContext.status[p.event_uid]?.startsWith("partial")?" · partial match":"");
  const status=state.fireContext?.status[p.event_uid];
  return status==="ambiguous"?"Fire age unresolved · multiple candidate fires":status?"Fire age unavailable · no confirmed match":"Fire context pending";
}
function contextMessage() {
  if(!state.fireContext) return state.fireError?"Perimeter context unavailable; warning archive is unaffected.":"Loading wildfire perimeter context…";
  const c=state.fireContext, stale=Date.now()-Date.parse(c.checked_utc)>FIRE_DELAY_MS;
  return (state.fireError||stale?"Cached fire context · ":"Fire context checked ")+dateText(c.checked_utc)+(state.meta?.geojson_sha256&&c.archive_sha256!==state.meta.geojson_sha256?" · newer warning archive; new matches pending":"");
}
function renderFireLayer() {
  const summary=summarizeAges(state.scopeFeatures,state.fireContext);
  $("fire-map-status").textContent=state.fireContext?fmt(summary.fires.length)+(summary.fires.length===1?" linked fire perimeter · ":" linked fire perimeters · ")+((state.fireError||Date.now()-Date.parse(state.fireContext.checked_utc)>FIRE_DELAY_MS)?"cached":"MTBS / WFIGS")+(state.meta?.geojson_sha256!==state.fireContext.archive_sha256?" · new matches pending":""):state.fireError?"Perimeter context unavailable":"Loading perimeter context…";
  $("fire-key").hidden=!state.perimeters;
  if(!fireGroup) return;
  fireGroup.clearLayers();
  if(!state.perimeters) return;
  for(const fire of summary.fires) {
    const feature=state.fireContext.fireIndex.get(fire.id);
    const layer=L.geoJSON(feature,{pane:"firePerimeters",renderer:fireRenderer,
      style:{color:"#f2c14e",weight:2.5,dashArray:"6 4",fillColor:"#f2c14e",fillOpacity:.06,opacity:.95}});
    layer.bindPopup(()=>{
      const box=popup(fire.name,fire.date_basis+" · "+fire.start_date,[fmt(fire.count)+" selected warnings", "Median age at issuance · "+fmt(fire.median)+" days", "Source: "+fire.source+" · boundary as available now"]);
      const b=el("button","Search warning history","small-btn");b.type="button";b.onclick=()=>{$("scar-search").value=fire.name;applyArchiveInputs();};
      box.append(b,link("Perimeter source",state.fireContext.sources[fire.source].url));return box;
    });
    layer.addTo(fireGroup);
  }
}
function renderAges() {
  const m=summarizeAges(state.scopeFeatures,state.fireContext);
  $("fire-context-status").textContent=contextMessage();
  $("age-linked").textContent=fmt(m.linked)+" / "+fmt(state.scopeFeatures.length);
  $("age-pairs").textContent=fmt(m.pairs);
  $("age-fires").textContent=fmt(m.fires.length);
  $("age-unresolved").textContent=fmt(m.unmatched)+" unmatched · "+fmt(m.ambiguous)+" ambiguous · "+fmt(m.pending)+" pending"+(m.partial?" · "+fmt(m.partial)+" partially matched":"");
  const max=Math.max(1,...m.bins.map(b=>b.count));
  $("age-bars").replaceChildren(...m.bins.map(b=>{
    const row=el("div",null,"age-bar-row"),track=el("div",null,"age-bar-track"),bar=el("i");
    bar.style.width=(b.count/max*100)+"%";track.append(bar);
    row.append(el("span",b.label),track,el("strong",fmt(b.count)));return row;
  }));
  const body=$("age-fire-rows");
  body.replaceChildren(...m.fires.map(f=>{
    const row=el("tr"),name=el("td"),button=el("button",f.name,"text-btn");
    button.type="button";button.onclick=()=>{$("scar-search").value=f.name;applyArchiveInputs();};
    name.append(button,el("small",f.source+" · "+f.date_basis));
    row.append(name,el("td",f.start_date),el("td",fmt(f.count)),el("td",fmt(f.median)));return row;
  }));
  $("age-empty").hidden=m.fires.length>0;
  $("export-age").disabled=!state.scopeFeatures.length;
}
function exportAge() {
  const rows=[["warning_id","wfo","issued_utc","fire_id","fire_name","reported_start_date","date_basis","source","age_days","match_status"]];
  for(const {properties:p} of state.scopeFeatures) {
    const found=warningMatches(p,state.fireContext);
    const status=state.fireContext?.status[p.event_uid]||"pending";
    if(found.length) for(const m of found) rows.push([p.event_uid,p.wfo,p.issued_utc,m.id,m.name,m.start_date,m.date_basis,m.source,m.age_days,status]);
    else rows.push([p.event_uid,p.wfo,p.issued_utc,"","","","","","",status]);
  }
  const csv=rows.map(r=>r.map(v=>'"'+String(v).replaceAll('"','""')+'"').join(",")).join("\r\n");
  downloadFile(archiveFilename("fire-age.csv"),"\ufeff"+csv,"text/csv;charset=utf-8");
}
async function loadFireContext() {
  if(fireBusy)return;
  fireBusy=true;
  try {
    const next=indexContext(await get("./data/fire_context.json?v="+Date.now(),60000).then(r=>r.json()));
    if(!state.fireContext || Date.parse(next.checked_utc)>=Date.parse(state.fireContext.checked_utc)) state.fireContext=next;
    state.fireError=false;
  }catch{state.fireError=true;}
  finally {
    fireBusy=false;renderFireLayer();applyMapLayers();
    if(state.view==="age")renderAges();
    if(state.view==="ffe")renderFFE();
    if(state.view==="recent")renderFeed();
  }
}

function ffeContextMessage(){
  const c=state.ffeContext;
  if(!c)return state.ffeError?"FFE archive unavailable; FFW and live alert feeds are unaffected.":"Checking archived FFW / FFS lifecycles…";
  const stale=state.ffeError||Date.now()-Date.parse(c.checked_through_utc)>ARCHIVE_DELAY_MS;
  const lag=state.meta?.geojson_sha256!==c.archive_sha256||Date.parse(state.meta?.checked_through_utc||0)>Date.parse(c.checked_through_utc);
  return (stale?"Cached FFE context through ":"FFE archive checked through ")+dateText(c.checked_through_utc)+(lag?" · newer FFW check pending":"");
}
function ffePopupNotice(p){
  const r=ffeRecord(p,state.ffeContext);
  if(r?.status!=="confirmed")return [];
  const d=r.declaration;
  return [el("p","FLASH FLOOD EMERGENCY · "+dateText(d.declared_utc)+(d.stage==="initial"?" · initial warning":" · follow-up +"+d.delay_minutes+" min"),"ffe-event-badge")];
}
function ffeGeometry(item){return item.declaration.geometry || item.feature.geometry || null;}
function updateFFEIsolate(){
  $("ffe-isolate").textContent=state.ffeLayer&&!$("toggle-archive").checked?"Restore warning polygons":"Isolate FFE polygons";
}
function setFFEVisible(on,write=true){
  state.ffeLayer=on?"1":"";
  $("toggle-ffe").checked=on;
  renderFFELayer();applyMapLayers();updateFFEIsolate();
  if(write)writePageSettings();
}
function renderFFELayer(){
  const m=ffeOverview(state.scopeFeatures,state.ffeContext);
  $("stat-ffe").textContent=state.ffeContext?fmt(m.records.length)+" confirmed FFE"+(m.records.length===1?"":"s"):"FFE check pending";
  $("stat-ffe").title=ffeContextMessage();
  $("ffe-map-status").textContent=!state.ffeContext?(state.ffeError?"FFE context unavailable":"Checking FFE context…"):
    fmt(m.records.length)+" confirmed FFE"+(m.records.length===1?"":"s")+(m.unknown?" · "+fmt(m.unknown)+" pending":"")+(state.ffeLayer?" · "+fmt(m.mapped)+" declaration polygons":"")+(state.ffeError||Date.now()-Date.parse(state.ffeContext.checked_through_utc)>ARCHIVE_DELAY_MS?" · cached":"")+(state.meta?.geojson_sha256!==state.ffeContext.archive_sha256||Date.parse(state.meta?.checked_through_utc||0)>Date.parse(state.ffeContext.checked_through_utc)?" · newer archive pending":"");
  $("ffe-key").hidden=!state.ffeLayer;
  if(!ffeGroup)return;
  ffeGroup.clearLayers();ffeMapEvents.clear();
  if(!state.ffeLayer)return;
  for(const item of [...m.records].reverse()){
    const geom=ffeGeometry(item);if(!geom)continue;
    const p=item.feature.properties,d=item.declaration,actual=!!d.geometry;
    const layer=L.geoJSON(geom,{pane:"ffePolygons",renderer:ffeRenderer,
     style:{color:"#ff4169",weight:3.4,fillColor:"#ff3154",fillOpacity:.18,opacity:1,...(!actual?{dashArray:"7 5"}:{})}});
    layer.bindPopup(()=>{
      const box=popup("Flash Flood Emergency · "+p.wfo,dateText(d.declared_utc),
        [p.burn_scars.join(" / ")||"Burn name unspecified",d.stage==="initial"?"Emergency at initial warning":"Escalated "+fmt(d.delay_minutes)+" minutes after FFW issuance",d.evidence,
          actual?"Footprint: first emergency declaration bulletin":"Fallback: original FFW footprint; declaration polygon unavailable"]);
      box.append(weatherDetails(p),el("p",ageText({...p,issued_utc:d.declared_utc}),"age-context"),link("Open IEM warning lifecycle",p.vtec_url));
      return box;
    },{maxWidth:330,maxHeight:310});
    layer.addTo(ffeGroup);ffeMapEvents.set(p.event_uid,layer);
  }
}
function focusFFE(uid){
  setFFEVisible(true);
  const l=ffeMapEvents.get(uid);
  if(!l||!map)return;
  regionViewPinned=false;bringMapIntoView();map.stop();map.fitBounds(l.getBounds(),{padding:[45,45],maxZoom:11});
  l.openPopup();
}
function ffeAgeLabel(item){
  const ages=warningMatches({...item.feature.properties,issued_utc:item.declaration.declared_utc},state.fireContext);
  return ages.length?ages.map(a=>a.name+" · "+fmt(a.age_days)+" d").join(" / "):"Unmatched";
}
function renderFFEInventory(m){
  $("ffe-empty").hidden=m.records.length>0;
  const body=$("ffe-inventory-rows");body.replaceChildren(...m.records.map(item=>{
    const p=item.feature.properties,d=item.declaration,tr=el("tr"),name=el("td"),title=el("button",p.wfo+" · "+(p.burn_scars.join(" / ")||"Unnamed burn"),"text-btn");
    title.type="button";title.disabled=!ffeGeometry(item);title.addEventListener("click",()=>focusFFE(p.event_uid));
    name.append(title,el("small",p.event_uid),el("small",d.postfire_text?"Post-fire text in declaration":"Initial warning post-fire context"));
    const stamp=el("td",dateText(d.declared_utc)),stage=el("td",d.stage==="initial"?"Initial":"+"+fmt(d.delay_minutes)+" min"),
      met=el("td",weatherTypes[weatherClass(p)]?.label||"Not specified"),age=el("td",ffeAgeLabel(item)),source=el("td");
    source.append(link("IEM",p.vtec_url));
    tr.append(name,stamp,stage,age,met,source);
    return tr;
  }));
}
function renderFFEHeat(m){
  const yearly=state.ffeHeat==="year";
  const years=[...new Set([...selectedYears(),...m.records.map(x=>Number(x.declaration.declared_utc.slice(0,4)))])].sort((a,b)=>a-b);
  const cols=yearly?years:months;
  const table=el("table",null,"ffe-heat"),thead=table.createTHead(),hr=thead.insertRow();
  for(const x of ["Region / WFO",...cols,"Total"]){const th=el("th",String(x));th.scope="col";hr.append(th);}
  const body=table.createTBody();
  const addRow=(label,items,kind)=>{
    const tr=body.insertRow();tr.className=kind;
    const th=el("th",label);th.scope="row";tr.append(th);
    for(let i=0;i<cols.length;i++){
      const n=items.filter(x=>yearly?Number(x.declaration.declared_utc.slice(0,4))===cols[i]:Number(x.declaration.declared_utc.slice(5,7))===i+1).length;
      const td=el("td",n?fmt(n):"0","ffe-cell "+(n>=8?"ffe-band4":n>=4?"ffe-band3":n>=2?"ffe-band2":n?"ffe-band1":"ffe-band0"));
      td.title=label+" · "+cols[i]+": "+n+" confirmed FFE"+(n===1?"":"s");tr.append(td);
    }
    tr.append(el("td",fmt(items.length),"ffe-total"));
  };
  addRow("Selected total",m.records,"ffe-rollup");
  for(const region of regions.filter(r=>inScope(r.name))){
    const items=m.records.filter(x=>x.feature.properties.region===region.name);
    addRow(region.short||region.name,items,"ffe-rollup");
    for(const office of state.scopeRows.filter(r=>r.region===region.name)){
      addRow(office.wfo,items.filter(x=>x.feature.properties.wfo===office.wfo),"");
    }
  }
  $("ffe-heat-table").replaceChildren(table);
}
function renderFFEContext(m){
  const groups=new Map();
  for(const x of m.records){
    const key=weatherClass(x.feature.properties);
    groups.set(key,(groups.get(key)||0)+1);
  }
  const w=$("ffe-weather-rows");w.replaceChildren(...[...groups].sort((a,b)=>b[1]-a[1]).map(([key,n])=>{
    const r=el("div",null,"ffe-context-row"),track=el("div",null,"age-bar-track"),bar=el("i");
    bar.style.width=(100*n/Math.max(1,m.records.length))+"%";track.append(bar);
    r.append(el("span",weatherTypes[key]?.label||key),track,el("strong",fmt(n)));return r;
  }));
  if(!groups.size)w.append(el("p","No confirmed FFEs in selection.","empty"));
  $("ffe-age-comparison-note").textContent=fmt(m.ffeAgePairs)+" FFE warning–fire pairs / "+fmt(m.otherAgePairs)+" other screened warning–fire pairs with matched start dates. Both use age at initial FFW issuance; unmatched fires excluded.";
  const box=$("ffe-age-comparison");box.replaceChildren(...m.ageDist.map(b=>{
    const row=el("div",null,"ffe-compare-row"),bars=el("div",null,"ffe-compare-bars");
    for(const [n,total,cls] of [[b.ffe,m.ffeAgePairs,"ffe-red"],[b.other,m.otherAgePairs,"ffe-blue"]]){
      const r=el("div",null,"ffe-pct-row"),track=el("div",null,"age-bar-track"),bar=el("i",null,cls);
      const pct=total?100*n/total:0;bar.style.width=pct+"%";track.append(bar);
      r.append(track,el("small",total?pct.toFixed(1)+"% ("+fmt(n)+")":"—"));bars.append(r);
    }
    row.append(el("span",b.label),bars);return row;
  }));
}
function renderFFE(){
  const m=ffeOverview(state.scopeFeatures,state.ffeContext,state.fireContext,true);
  $("ffe-context-status").textContent=ffeContextMessage();
  $("ffe-count").textContent=state.ffeContext?fmt(m.records.length):"—";
  $("ffe-share").textContent=m.share===null?"—":m.share.toFixed(2)+"%";
  $("ffe-office-count").textContent=state.ffeContext?fmt(m.officeCount):"—";
  $("ffe-stage").textContent=state.ffeContext?fmt(m.initial)+" / "+fmt(m.upgraded):"—";
  $("ffe-delay").textContent=m.medianDelay===null?"—":fmt(m.medianDelay)+" min";
  $("ffe-age").textContent=m.medianAge===null?"—":fmt(m.medianAge)+" d";
  $("ffe-age-n").textContent=fmt(m.agePairs)+" matched pairs";
  $("ffe-coverage").textContent=fmt(m.known)+" screened/resolved of "+fmt(state.scopeFeatures.length)+" warnings · "+fmt(m.unknown)+" pending/unknown · "+fmt(m.postfire)+" declarations explicitly reference post-fire context. Share uses screened/resolved warnings.";
  const c=state.ffeContext?.index_check;
  $("ffe-index-qa").textContent=c?.status==="checked"?"IEM index QA (full archive): "+fmt(c.matched)+" matched · "+fmt(c.index_only.length)+" index-only · "+fmt(c.declaration_only.length)+" declaration-only.":"IEM emergency-index QA unavailable or pending.";
  for(const b of document.querySelectorAll("[data-ffe-panel]"))b.setAttribute("aria-pressed",String(b.dataset.ffePanel===state.ffePanel));
  for(const p of document.querySelectorAll("[data-ffe-section]"))p.hidden=p.dataset.ffeSection!==state.ffePanel;
  for(const b of document.querySelectorAll("[data-ffe-heat]"))b.setAttribute("aria-pressed",String(b.dataset.ffeHeat===state.ffeHeat));
  if(state.ffePanel==="inventory")renderFFEInventory(m);
  else if(state.ffePanel==="heat")renderFFEHeat(m);
  else renderFFEContext(m);
  $("export-ffe-csv").disabled=!m.records.length;
  $("export-ffe-geo").disabled=!m.records.length;
  $("ffe-isolate").disabled=!m.records.length;updateFFEIsolate();
}
function ffeExportProps(item){
  const p=item.feature.properties,d=item.declaration,r=item.record;
  return {event_uid:p.event_uid,wfo:p.wfo,region:p.region,burn_scars:p.burn_scars.join(" / "),issued_utc:p.issued_utc,
    ffe_declared_utc:d.declared_utc,stage:d.stage,escalation_minutes:d.delay_minutes,weather_setup:weatherTypes[weatherClass(p)]?.label||"Not specified",
    burn_age_at_ffe:ffeAgeLabel(item),declaration_mentions_postfire:d.postfire_text,
    evidence_type:d.evidence_type,evidence:d.evidence,product_filename:d.product_filename,vtec:d.vtec,
    geometry_source:d.geometry_source,initial_seen:r.initial_seen,vtec_url:p.vtec_url};
}
function exportFFECsv(){
  const rows=ffeOverview(state.scopeFeatures,state.ffeContext).records.map(ffeExportProps);
  if(!rows.length)return;
  const columns=Object.keys(rows[0]),quote=v=>'"'+String(v??"").replaceAll('"','""')+'"';
  const csv=[columns,...rows.map(r=>columns.map(k=>r[k]))].map(row=>row.map(quote).join(",")).join("\r\n");
  downloadFile(archiveFilename("flash-flood-emergencies.csv"),"\ufeff"+csv,"text/csv;charset=utf-8");
}
function exportFFEGeo(){
  const items=ffeOverview(state.scopeFeatures,state.ffeContext).records;
  downloadFile(archiveFilename("flash-flood-emergencies.geojson"),JSON.stringify({type:"FeatureCollection",features:items.map(x=>({type:"Feature",geometry:x.declaration.geometry||null,properties:ffeExportProps(x)}))}),"application/geo+json");
}
async function loadFFEContext(){
  if(ffeBusy)return;ffeBusy=true;
  try{
    const c=indexFFE(await get("./data/ffe_context.json?v="+Date.now(),45000).then(r=>r.json()));
    if(!state.ffeContext||Date.parse(c.checked_through_utc)>=Date.parse(state.ffeContext.checked_through_utc))state.ffeContext=c;
    state.ffeError=false;
  }catch{state.ffeError=true;}
  finally{ffeBusy=false;renderFFELayer();applyMapLayers();if(state.view==="ffe")renderFFE();if(state.view==="recent")renderFeed();}
}

document.querySelectorAll("[role=tab]").forEach((b, index, all) => {
  b.addEventListener("click", () => tabView(b.dataset.view));
  b.addEventListener("keydown", (e) => {
    const next = {
      ArrowRight: (index + 1) % all.length,
      ArrowLeft: (index + all.length - 1) % all.length,
      Home: 0,
      End: all.length - 1,
    }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    tabView(all[next].dataset.view);
    all[next].focus();
  });
});
document.querySelectorAll("[data-sort]").forEach((b) =>
  b.addEventListener("click", () => {
    const k = b.dataset.sort;
    state.dir = k === state.sort ? -state.dir : k === "total_ffw" ? -1 : 1;
    state.sort = k;
    renderTable();
  }),
);
$("search").addEventListener("input", renderTable);
$("export-csv").addEventListener("click", exportCsv);
$("export-geo").addEventListener("click", () => {
  const codes = new Set(shownRows().map((r) => r.wfo));
  const features = state.scopeFeatures.filter((f) =>
    codes.has(f.properties.wfo),
  ).map(f=>({...f,properties:{...f.properties,fire_matches:warningMatches(f.properties,state.fireContext),fire_match_status:state.fireContext?.status[f.properties.event_uid] || "pending",ffe_status:ffeRecord(f.properties,state.ffeContext)?.status||"pending",ffe_declared_utc:ffeRecord(f.properties,state.ffeContext)?.declaration?.declared_utc||null,ffe_declaration_stage:ffeRecord(f.properties,state.ffeContext)?.declaration?.stage||null}}));
  downloadFile(
    archiveFilename("warnings.geojson"),
    JSON.stringify({ type: "FeatureCollection", features }),
    "application/geo+json",
  );
});
$("feed-more").addEventListener("click", () => {
  state.limit += 16;
  renderFeed();
});
for (const mode of ["month", "year"])
  $("heat-" + mode).addEventListener("click", () => {
    state.heat = mode;
    writePageSettings();
    renderHeat();
  });
for (const unit of ["count", "share"])
  $("unit-" + unit).addEventListener("click", () => {
    state.asShare = unit === "share";
    renderHeat();
  });
for (const button of document.querySelectorAll("[data-region]"))
  button.addEventListener("click", () => selectRegion(button.dataset.region));
for (const radio of document.querySelectorAll('input[name="basemap"]'))
  radio.addEventListener("change", () => selectBasemap(radio.value));
$("weather-filter").addEventListener("change", () => {
  const selected = $("weather-filter").value;
  if (selected !== "all") state.color = "weather";
  state.weather = selected;
  prepareWeatherArchive();
  buildMapLayers();
  selectRegion(state.region);
});
$("color-select").addEventListener("change", () => {
  state.color = $("color-select").value;
  applyColor();
  writePageSettings();
});
addEventListener("popstate", () => {
  const settings = readPageSettings();
  const filterChanged = ["weather","from","to","scar"].some(k=>settings[k]!==state[k]);
  const scopeChanged = settings.region !== state.region || filterChanged;
  const colorChanged = settings.color !== state.color;
  state.heat = settings.heat;
  state.color = settings.color;
  state.perimeters=settings.perimeters;
  state.ffeLayer=settings.ffeLayer;
  $("toggle-ffe").checked=!!state.ffeLayer;
  $("toggle-perimeters").checked=!!state.perimeters;
  $("fire-key").hidden=!state.perimeters;
  if (filterChanged) {
    for (const k of ["weather","from","to","scar"]) state[k]=settings[k];
    syncArchiveInputs();
    prepareWeatherArchive();
    buildMapLayers();
  } else if (colorChanged) applyColor();
  if (scopeChanged) selectRegion(settings.region, false);
  else {renderFireLayer();renderFFELayer();applyMapLayers();}
  if (settings.basemap !== state.basemap)
    selectBasemap(settings.basemap, false);
  tabView(settings.view, false);
});
const heatTable = $("heat-table");
$("heat-unpin").addEventListener("click", () => {
  pinnedHeatCell?.focus();
  releaseHeatCell();
});
for (const type of ["pointerover", "focusin", "click"])
  heatTable.addEventListener(type, (event) => {
    const cell = event.target.closest(".heat-value");
    if (!cell) return;
    if (type === "pointerover" && pinnedHeatCell) return;
    if (type === "focusin" && pinnedHeatCell !== cell) releaseHeatCell();
    if (type === "click") {
      pinnedHeatCell = cell;
      $("heat-unpin").hidden = false;
      $("heat-unpin").parentElement.hidden = false;
    }
    showHeatCell(cell);
    if (type !== "pointerover") {
      const old = heatTable.querySelector('.heat-value[tabindex="0"]');
      if (old) old.tabIndex = -1;
      cell.tabIndex = 0;
    }
  });
$("panel-heat").addEventListener("keydown", (event) => {
  if (event.key === "Escape" && pinnedHeatCell) {
    pinnedHeatCell.focus();
    releaseHeatCell();
  }
});
heatTable.addEventListener("keydown", (event) => {
  const cell = event.target.closest(".heat-value");
  if (
    !cell ||
    ![
      "ArrowUp",
      "ArrowDown",
      "ArrowLeft",
      "ArrowRight",
      "Home",
      "End",
    ].includes(event.key)
  )
    return;
  event.preventDefault();
  const row = cell.closest("tr"),
    buttons = [...row.querySelectorAll(".heat-value")];
  const index = Number(cell.dataset.col);
  let next;
  if (event.key === "ArrowUp" || event.key === "ArrowDown") {
    const rows = [...heatTable.querySelectorAll("tbody tr")].filter((r) =>
      r.querySelector(".heat-value"),
    );
    next = rows[
      rows.indexOf(row) + (event.key === "ArrowUp" ? -1 : 1)
    ]?.querySelector('[data-col="' + index + '"]');
  } else {
    const col = {
      Home: 0,
      End: buttons.length - 1,
      ArrowLeft: index - 1,
      ArrowRight: index + 1,
    }[event.key];
    next = buttons[col];
  }
  if (next) next.focus();
});
for (const id of ["method-open", "coverage-info"])
  $(id).addEventListener("click", () => $("method-dialog").showModal());
$("method-close").addEventListener("click", () => $("method-dialog").close());
$("method-dialog").addEventListener("click", (e) => {
  if (
    e.target === $("method-dialog") &&
    e.offsetX >= 0 &&
    !e.target.matches(":focus")
  ) {
    const r = e.target.getBoundingClientRect();
    if (
      e.clientX < r.left ||
      e.clientX > r.right ||
      e.clientY < r.top ||
      e.clientY > r.bottom
    )
      e.target.close();
  }
});
Object.assign(state, readPageSettings());
syncArchiveInputs();
setupWorkspaceDivider();
updateWorkspaceStart();
const workspaceObserver=new ResizeObserver(updateWorkspaceStart);
workspaceObserver.observe(document.querySelector(".masthead"));
workspaceObserver.observe($("archive-error"));
window.addEventListener("resize",updateWorkspaceStart);
$("toggle-perimeters").checked=!!state.perimeters;
$("toggle-perimeters").addEventListener("change",()=>{state.perimeters=$("toggle-perimeters").checked?"1":""; renderFireLayer(); applyMapLayers();writePageSettings();});
$("archive-filters").addEventListener("submit",e=>{e.preventDefault();applyArchiveInputs();});
for(const id of ["archive-from","archive-to"]) $(id).addEventListener("input",()=>$("archive-to").setCustomValidity(""));
$("clear-archive-filters").addEventListener("click",()=>{for(const k of ["from","to","scar"]) state[k]="";syncArchiveInputs();applyArchiveInputs();});
$("fit-selection").addEventListener("click",fitSelectedWarnings);
$("export-age").addEventListener("click",exportAge);
$("toggle-ffe").checked=!!state.ffeLayer;
$("toggle-ffe").addEventListener("change",()=>setFFEVisible($("toggle-ffe").checked));
$("ffe-isolate").addEventListener("click",()=>{
  const isolate=$("toggle-archive").checked||!state.ffeLayer;
  $("toggle-archive").checked=!isolate;setFFEVisible(true);
  renderFFE();
});
$("toggle-archive").addEventListener("change",updateFFEIsolate);
for(const b of document.querySelectorAll("[data-ffe-panel]")) b.addEventListener("click",()=>{state.ffePanel=b.dataset.ffePanel;renderFFE();});
for(const b of document.querySelectorAll("[data-ffe-heat]")) b.addEventListener("click",()=>{state.ffeHeat=b.dataset.ffeHeat;renderFFE();});
$("stat-ffe").addEventListener("click",()=>tabView("ffe"));
$("export-ffe-csv").addEventListener("click",exportFFECsv);
$("export-ffe-geo").addEventListener("click",exportFFEGeo);
tabView(state.view, false);
setupLegend();
setupMap();
refreshScope();
loadArchive();
pollActive();
setInterval(pollActive, 120000);
setInterval(loadArchive, 1800000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && Date.now() - lastPoll >= 120000) pollActive();
});
