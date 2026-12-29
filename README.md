# Western U.S. Burn-Scar Flash Flood Warning Tracker

An interactive archive of initial NWS flash flood warnings that explicitly identify a post-fire flood or debris-flow threat in 33 western forecast offices. The map combines historical warning polygons and the NWS active-alert feed. The right panel provides a searchable office table, monthly and annual heatmaps, a recent-event feed, and CSV and GeoJSON exports.

## Using the dashboard

- The main page opens the **WFO breakdown**. A region-only link opens the regional heat map. Selecting a region zooms the map and updates the office totals, archived and active warning layers, analytics and exports. Copy the page URL to share the current region, period and tab. **Reset Western U.S.** restores all 33 offices. **Northern & Central Rockies** is the display name for the existing eleven-office region (CO, WY, UT, MT and North Platte, NE); its stable `rockies` filter and WFO membership are unchanged. The frontend normalizes historical region values by issuing WFO, preserving the source archive and its checksums.
- The heat map opens in monthly count mode. Switch to **Region / WFO × Year** to see every year from the November 1, 2005 archive start. **Share %** uses the row’s total under the current filters. A zero means no qualifying initial warning was found in that period. Hover, tap or use the arrow keys to inspect a cell. Click to pin its details and open the latest IEM warning in that cell. Monthly cells give seasonal weather context. Annual cells report the busiest month or tied months from that year’s warnings. The first year begins November 1 and the latest year runs through the displayed IEM check.
- Office markers show warning counts for the selected geography and archive date/name filters. Pink marks more than 100 warnings, orange 30–100, gold 10–29, blue 1–9, and gray zero. Offices with 30 or more warnings appear in the hotspot group. Archived warning footprints can be colored by issuance season. The legend independently switches the July–September, October–March and April–June layers and the live NWS layer. The seasonal cards summarize timing. They do not identify the mechanism of an individual storm.
- **Weather Setups — Coming Soon.** Meteorological attribution is paused pending research using archived WPC MPDs, analyses and observations. Individual warning excerpts remain available as source evidence. The original warning archive, all counts, and live alerts are unchanged.
- Choose **Dark Gray**, **Topographic**, **Satellite** or **OpenStreetMap** in the **Map background** bar above the map. July–September footprints use bright green on Dark Gray and Satellite and a deeper green on Topographic and OpenStreetMap. Roll the mouse wheel over a location to zoom toward it or use the + and − buttons. Toggle WFO labels, state boundaries and archived polygons on the map. **Overlays** controls office markers and dark-map place names. If tiles are missing, a status message identifies the selected background and local terrain fills gaps.
- The WFO table supports sorting and searches by code, city, state, region or named burn. CSV exports the displayed offices, including all calendar years and monthly totals. GeoJSON exports the warnings matching the setup selection for those offices. Recent events link to their IEM VTEC records and mapped warning footprints.

## Archive method and coverage

1. The backfill begins November 1, 2005. For each interval, retrieve the original FFW products for all 33 office PILs from IEM AFOS in ZIP format. Read individual ZIP entries, including products with identical office and minute filenames.
2. Inspect each NWS product segment independently. Require the exact operational `/O.NEW.Kxxx.FF.W.nnnn.begin-end/` tag. Use office, VTEC year and ETN as the event key. Continuations, extensions, expirations, cancellations, tests and county duplicates do not create records. Inspect hydrologic VTEC cause in the same segment and the matched GIS record to exclude dam or levee failures.
3. Require positive burn-scar, burn-area, recently burned land or post-fire wording in the local hazard, locations, impacts or other relevant warning text. General preparedness advice by itself is insufficient. Wording and extracted scar names vary by forecaster and era. An implied fire threat without recognizable burned-land wording may be missed. Named burns are identified from the text. A warning can name multiple burns and still counts once. Excerpts and event links support review.
4. Read the initial storm-based polygons from IEM watchwarn’s zipped shapefile using both `limit1=1` and `limitps=1` with FF/W filters. Match the issuing office, VTEC year, ETN and issuance or product time. If IEM lacks the matching shape, decode that warning segment’s published LAT…LON. A text-verified warning without either shape is counted and has null GeoJSON geometry. Polygon footprints describe warned areas, not burned-area boundaries.
5. Preserve weather excerpts from the qualifying initial segment as source evidence. The public Weather Setups categories are paused; warning text and calendar windows alone do not establish the meteorological driver.
6. WFO groups and map points follow the supplied 33-office project roster, including MAF and LBF. The event state field refers to the office location. A warning can cover part of another state in that office’s warning area.

The text search extends into the period before operational flash flood VTEC tagging was widespread. Some early post-fire FFWs (including a Gaviota burn-area warning on November 9, 2005) lack the required NEW tag. The searched period therefore begins earlier than the first qualifying record. IEM also identifies October 1, 2007 as the start of official storm-based warnings. Early counts are incomplete for climatological comparisons. The archive counts warnings, not verified occurrences of flash floods or debris flows.

## Updates

The workflow **Update IEM Burn-Scar FFW Data** is dispatched every 30 minutes by cron-job.org through the GitHub Actions API, with the normal incremental input. Native GitHub schedule triggers are disabled. It also runs when its workflow or collector inputs change on main and supports manual dispatch. The external trigger uses a repository-scoped Actions-write credential; renew it before expiration. A successful HTTP dispatch response confirms acceptance only, not successful data publication. Normal updates revisit a seven-day window and merge by event key. After an interruption, the job also covers the gap since its previous successful check. Full backfill scans one year at a time and subdivides an interval if the AFOS 9,999-product limit is reached. Downloads are retried; a failed or truncated source job exits before the publish step. A single Git commit publishes the complete archive, summary and metadata. A final publication check verifies the local warning geometry checksum, matching FFW/FFE/fire archive versions, context coverage and freshness, and the public Pages metadata, summary and context snapshots. Failed context refreshes or a delayed publication surface as a failed workflow while preserving the last valid data. Manual workflow dispatch and the existing refresh-request mechanism remain available for recovery. The dashboard flags warning/FFE checks older than 75 minutes and fire context older than 30 hours as delayed/cached.

GitHub Pages is served from **main / (root)**. The repository workflow has `contents: write` for its data commit and `pages: write` to request a Pages rebuild explicitly after a bot push. The latest successful IEM check is recorded in `data/metadata.json`. Unchanged warning data retain their version and only the small heartbeat file changes. The browser checks archive versions for consistency before replacing its current view.

The separate browser-side live layer polls NWS every two minutes, requires an actual active FF.W from a tracked office, and filters for post-fire language or a matched archived event. Live replacement messages share the VTEC event key. A missing CAP polygon is indicated in the banner. If polling fails, the count shows unavailable and any previously received, still-unexpired alerts are identified as such. Use official NWS products for warning decisions.

## Run locally

Requires Python 3.11+ for the collector. The dashboard itself is static and ships with the populated archive.

```sh
python -m pip install -r requirements.txt
python scripts/fetch_iem_burn_scar_ffw.py --lookback-days 7
python -m http.server 8000
```

Open `http://localhost:8000/`. Use `--backfill` to rebuild the archive. On GitHub use **Actions → Update IEM Burn-Scar FFW Data → Run workflow** on main and select the backfill checkbox for the initial manual run.

## Sources

- [IEM warning GIS export and schema](https://mesonet.agron.iastate.edu/cgi-bin/request/gis/watchwarn.py?help)
- [IEM AFOS original bulletin archive](https://mesonet.agron.iastate.edu/cgi-bin/afos/retrieve.py?help)
- [IEM VTEC event browser](https://mesonet.agron.iastate.edu/vtec/) and [storm-based warning coverage](https://mesonet.agron.iastate.edu/cow/sbwsum.phtml)
- [National Weather Service alerts API](https://www.weather.gov/documentation/services-web-api)
- [Map and terrain sources](assets/SOURCES.md), [Leaflet license](vendor/leaflet/LICENSE) and [DM Sans license](assets/DM-Sans-LICENSE.txt)


### Warning filters and wildfire context

The archive controls accept inclusive UTC dates (open-ended if blank) and a case-insensitive, normalized burn-scar name substring. They combine with region filters across map, WFO statistics, monthly/annual heat maps, recent events and exports. Active NWS alerts remain independent of historical filters. The WFO table search is a local presentation/export filter, not an archive-wide selection.

The optional **Fire perimeters** layer and **Burn age** tab link to USDA Forest Service/USGS MTBS burned-area boundaries and NIFC WFIGS interagency wildfire perimeters. Matching requires a normalized fire name, positive-area spatial intersection with the initial FFW, and a reported ignition (MTBS) or discovery (WFIGS) date no later than warning issuance. Duplicate federal records are grouped using IRWIN or matching name, date and overlapping geometry; ambiguous distinct fires are not assigned. The mapped footprints are the available archive boundaries, not necessarily the perimeter as of issuance. Small/older fires, unnamed warnings, missing dates, invalid geometries and name variants may not match. Unmatched and partial matches are explicitly reported; they do not change warning totals.

The age distribution counts distinct warning–fire pairs, with age defined as elapsed UTC calendar days since the reported start date. It is not an assessment of hydrologic recovery, burn severity or debris-flow probability. The CSV retains unresolved warnings and source/date-basis fields for linked records.

The IEM workflow updates the primary archive first; the optional context stage generates `data/fire_context.json` atomically when the warning geometry hash changes or the context reaches 24 hours. A failed context refresh retains the last valid snapshot and never silently replaces it with an empty dataset. The browser checks this context with the IEM archive every 30 minutes and reports unavailable, cached or pending context. No warning or meteorology classifications are changed by the perimeter matching.

### Historical Flash Flood Emergency (FFE) context

The **FFEs** tab and independent **Historical FFEs** map toggle show the first documented formal emergency declaration for each verified initial post-fire FFW. The separate `data/ffe_context.json` snapshot scans archived NWS FFW and FFS products from IEM AFOS, matches operational FF.W VTEC by office/event number and the actual event lifecycle (including across UTC year boundaries), and counts a formal emergency headline or catastrophic damage-threat tag once per event. Follow-up statements may introduce an emergency; cancellation/expiration text and conditional references do not qualify. Multi-event ambiguous segments are not guessed. The IEM public emergency index independently cross-checks the detected event IDs but is not used as declaration evidence. Any index-only candidates remain pending.

The map draws the first declaration's bulletin LAT...LON polygon in red-pink; if missing, a dashed original FFW footprint is explicitly identified as a fallback. The GeoJSON exports declaration geometry only, retaining null geometry if unavailable. The monthly/annual heat maps use first declaration time and preserve the selection of initial warning cohorts from the global date, geography and name filters. The inventory shows original fire name, FFE declaration time, initial vs follow-up stage, elapsed minutes since initial VTEC issuance, source and burn age at declaration where a fire match exists. Medians and age comparison use linked warning–fire pairs; no matching age is inferred. Weather classification is temporarily unavailable pending independent research. The denominator for share is confirmed FFEs plus screened completed events for which no declaration was found. This is not an estimate of the probability of physical flash flooding or an actual impact count.

The warning archive remains unchanged. The existing half-hourly IEM workflow first publishes the normal warning archive, then refreshes the FFE context with a rolling seven-day lookback and extended catch-up when necessary. A first-time or explicitly requested full audit scans every annual AFOS interval. Failed or inconsistent refreshes preserve the last valid context and the browser labels delays, pending data or unavailable context. The live NWS polling cadence remains independent. The separate wildfire perimeter context continues as before.
