import { useEffect, useRef, useState } from "react";
import maplibregl, {
  type ImageSource,
  type StyleSpecification,
} from "maplibre-gl";
import type {
  AtlasResponse,
  LngLatTuple,
  OverlayLayerKey,
  ViewMode,
} from "../types/atlas";
import {
  createHotspotBadgeElement,
  createTargetPinElement,
} from "../utils/mapMarkers";
import { CurtainSwipeLayer } from "./CurtainSwipeLayer";

export const BENGALURU_CENTER: LngLatTuple = [77.675, 12.965];
export const BENGALURU_DEFAULT_ZOOM = 11.6;

const DARK_BASEMAP_STYLE: StyleSpecification = {
  version: 8,
  sources: {
    darkGrayBase: {
      type: "raster",
      tiles: [
        "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}",
      ],
      tileSize: 256,
      maxzoom: 16,
      attribution: "&copy; Esri, HERE, Garmin, OpenStreetMap contributors",
    },
    darkGrayRef: {
      type: "raster",
      tiles: [
        "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}",
      ],
      tileSize: 256,
      maxzoom: 16,
    },
  },
  layers: [
    {
      id: "dark-gray-base-layer",
      type: "raster",
      source: "darkGrayBase",
      paint: {
        "raster-brightness-max": 0.65,
        "raster-contrast": 0.18,
      },
    },
    {
      id: "dark-gray-ref-layer",
      type: "raster",
      source: "darkGrayRef",
      paint: {
        "raster-opacity": 0.55,
      },
    },
  ],
};

const OVERLAY_BASE_OPACITY: Record<OverlayLayerKey, number> = {
  seasonal_expansion: 0.85,
  permanent_water: 0.75,
  insufficient_data: 0.55,
};

const THEMATIC_KEYS: OverlayLayerKey[] = [
  "seasonal_expansion",
  "permanent_water",
  "insufficient_data",
];

export interface FlyTarget {
  lat: number;
  lon: number;
  zoom?: number;
  nonce: number;
}

interface AtlasMapProps {
  atlas: AtlasResponse | null;
  viewMode: ViewMode;
  layerVisibility: Record<OverlayLayerKey, boolean>;
  masterOpacity: number;
  pinCoords: { lat: number; lon: number } | null;
  selectedHotspotId: string | null;
  flyTarget: FlyTarget | null;
  onMapClick: (lat: number, lon: number) => void;
  onHotspotSelect: (lat: number, lon: number, id: string) => void;
  rightInspectorOpen: boolean;
}

export function AtlasMap({
  atlas,
  viewMode,
  layerVisibility,
  masterOpacity,
  pinCoords,
  selectedHotspotId,
  flyTarget,
  onMapClick,
  onHotspotSelect,
  rightInspectorOpen,
}: AtlasMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const pinMarkerRef = useRef<maplibregl.Marker | null>(null);
  const hotspotBadgesRef = useRef<maplibregl.Marker[]>([]);

  const [mapLoaded, setMapLoaded] = useState(false);
  const [splitPct, setSplitPct] = useState(50);

  const onMapClickRef = useRef(onMapClick);
  onMapClickRef.current = onMapClick;

  const onHotspotSelectRef = useRef(onHotspotSelect);
  onHotspotSelectRef.current = onHotspotSelect;

  // Initialize base MapLibre map once.
  useEffect(() => {
    if (!containerRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: DARK_BASEMAP_STYLE,
      center: BENGALURU_CENTER,
      zoom: BENGALURU_DEFAULT_ZOOM,
      attributionControl: false,
    });

    map.addControl(
      new maplibregl.AttributionControl({ compact: true }),
      "bottom-right",
    );

    const collapseCompactAttribution = () => {
      const attribEl = containerRef.current?.querySelector<HTMLElement>(
        ".maplibregl-ctrl-attrib",
      );
      if (!attribEl) return;
      attribEl.classList.add("maplibregl-compact");
      attribEl.classList.remove("maplibregl-compact-show");
      attribEl.removeAttribute("open");
    };
    collapseCompactAttribution();

    map.addControl(
      new maplibregl.NavigationControl({ showCompass: false }),
      "bottom-left",
    );

    mapRef.current = map;

    map.on("load", () => {
      collapseCompactAttribution();
      setMapLoaded(true);
    });

    map.on("click", (e) => {
      const candidateLayers = ["hotspot-core", "hotspot-glow"].filter((id) =>
        Boolean(map.getLayer(id)),
      );
      if (candidateLayers.length > 0) {
        const hits = map.queryRenderedFeatures(e.point, { layers: candidateLayers });
        if (hits.length > 0) {
          const props = hits[0].properties;
          const cLat = Number(props?.centroid_lat);
          const cLon = Number(props?.centroid_lon);
          const hsId = String(props?.id ?? "");
          if (Number.isFinite(cLat) && Number.isFinite(cLon)) {
            onHotspotSelectRef.current(cLat, cLon, hsId);
            return;
          }
        }
      }
      onMapClickRef.current(e.lngLat.lat, e.lngLat.lng);
    });

    map.on("mouseenter", "hotspot-core", () => {
      map.getCanvas().style.cursor = "pointer";
    });
    map.on("mouseleave", "hotspot-core", () => {
      map.getCanvas().style.cursor = "";
    });

    const resizeObserver = new ResizeObserver(() => {
      map.resize();
    });
    resizeObserver.observe(containerRef.current);

    return () => {
      resizeObserver.disconnect();
      hotspotBadgesRef.current.forEach((m) => m.remove());
      hotspotBadgesRef.current = [];
      pinMarkerRef.current?.remove();
      pinMarkerRef.current = null;
      setMapLoaded(false);
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Mount or update atlas image overlays, coverage grid outline, and hotspot GeoJSON layers.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded || !atlas) return;

    const { overlay_corners: c, overlay_urls: urls, hotspots } = atlas;
    const coords: [LngLatTuple, LngLatTuple, LngLatTuple, LngLatTuple] = [
      c.top_left,
      c.top_right,
      c.bottom_right,
      c.bottom_left,
    ];

    type GeoJsonData = Parameters<maplibregl.GeoJSONSource["setData"]>[0];

    // 1. Coverage grid dashed cyan outline
    const gridGeoJson: GeoJsonData = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: {},
          geometry: {
            type: "LineString",
            coordinates: [c.top_left, c.top_right, c.bottom_right, c.bottom_left, c.top_left],
          },
        },
      ],
    };
    const gridSrc = map.getSource("coverage-grid") as maplibregl.GeoJSONSource | undefined;
    if (gridSrc) {
      gridSrc.setData(gridGeoJson);
    } else {
      map.addSource("coverage-grid", { type: "geojson", data: gridGeoJson });
      map.addLayer({
        id: "coverage-grid-outline",
        type: "line",
        source: "coverage-grid",
        paint: {
          "line-color": "#9CA3AF",
          "line-width": 1.25,
          "line-dasharray": [4, 4],
          "line-opacity": 0.45,
        },
      });
    }

    // 2. Thematic raster image sources + dry RGB source (ordered below hotspots)
    const imageSources: Array<{
      id: string;
      layerId: string;
      url: string;
      resampling: "nearest" | "linear";
      opacity: number;
    }> = [
      {
        id: "img-insufficient_data",
        layerId: "layer-insufficient_data",
        url: urls.insufficient_data,
        resampling: "nearest",
        opacity: OVERLAY_BASE_OPACITY.insufficient_data,
      },
      {
        id: "img-permanent_water",
        layerId: "layer-permanent_water",
        url: urls.permanent_water,
        resampling: "nearest",
        opacity: OVERLAY_BASE_OPACITY.permanent_water,
      },
      {
        id: "img-seasonal_expansion",
        layerId: "layer-seasonal_expansion",
        url: urls.seasonal_expansion,
        resampling: "nearest",
        opacity: OVERLAY_BASE_OPACITY.seasonal_expansion,
      },
      {
        id: "img-rgb_dry_best",
        layerId: "layer-rgb_dry_best",
        url: urls.rgb_dry_best,
        resampling: "linear",
        opacity: 1,
      },
    ];

    for (const item of imageSources) {
      const existing = map.getSource(item.id) as ImageSource | undefined;
      if (existing) {
        existing.updateImage({ url: item.url, coordinates: coords });
      } else {
        map.addSource(item.id, {
          type: "image",
          url: item.url,
          coordinates: coords,
        });
        map.addLayer(
          {
            id: item.layerId,
            type: "raster",
            source: item.id,
            paint: {
              "raster-opacity": item.opacity,
              "raster-resampling": item.resampling,
              "raster-fade-duration": 0,
            },
          },
          "coverage-grid-outline",
        );
      }
    }

    // 3. Hotspots GeoJSON circle layers
    const hotspotGeoJson: GeoJsonData = {
      type: "FeatureCollection",
      features: hotspots.map((hs, idx) => ({
        type: "Feature",
        properties: {
          id: hs.id,
          rank: idx + 1,
          rankLabel: `#${String(idx + 1).padStart(2, "0")}`,
          centroid_lat: hs.centroid_lat,
          centroid_lon: hs.centroid_lon,
          area_hectares: hs.area_hectares,
          selected: hs.id === selectedHotspotId,
        },
        geometry: {
          type: "Point",
          coordinates: [hs.centroid_lon, hs.centroid_lat],
        },
      })),
    };

    const hsSrc = map.getSource("hotspots") as maplibregl.GeoJSONSource | undefined;
    if (hsSrc) {
      hsSrc.setData(hotspotGeoJson);
    } else {
      map.addSource("hotspots", { type: "geojson", data: hotspotGeoJson });
      map.addLayer({
        id: "hotspot-glow",
        type: "circle",
        source: "hotspots",
        paint: {
          "circle-radius": ["case", ["get", "selected"], 15, 11],
          "circle-color": "#f59e0b",
          "circle-opacity": ["case", ["get", "selected"], 0.35, 0.2],
        },
      });
      map.addLayer({
        id: "hotspot-core",
        type: "circle",
        source: "hotspots",
        paint: {
          "circle-radius": ["case", ["get", "selected"], 6, 4.5],
          "circle-color": ["case", ["get", "selected"], "#fde047", "#fbbf24"],
          "circle-stroke-color": "#060911",
          "circle-stroke-width": 1.5,
        },
      });
    }
  }, [atlas, mapLoaded, selectedHotspotId]);

  // Render crisp DOM rank badges (#01..#15) for hotspots (works cleanly without glyph fonts).
  useEffect(() => {
    const map = mapRef.current;
    hotspotBadgesRef.current.forEach((m) => m.remove());
    hotspotBadgesRef.current = [];
    if (!map || !mapLoaded || !atlas) return;

    const markers = atlas.hotspots.map((hs, idx) => {
      const rankLabel = `#${String(idx + 1).padStart(2, "0")}`;
      const el = createHotspotBadgeElement(rankLabel, hs.id === selectedHotspotId);
      el.addEventListener("click", (ev) => {
        ev.stopPropagation();
        onHotspotSelectRef.current(hs.centroid_lat, hs.centroid_lon, hs.id);
      });
      return new maplibregl.Marker({
        element: el,
        anchor: "left",
        offset: [8, -8],
      })
        .setLngLat([hs.centroid_lon, hs.centroid_lat])
        .addTo(map);
    });

    hotspotBadgesRef.current = markers;

    return () => {
      markers.forEach((m) => m.remove());
      hotspotBadgesRef.current = [];
    };
  }, [atlas, mapLoaded, selectedHotspotId]);

  // Update layer visibility & opacity when mode, toggles, or slider changes.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded || !atlas) return;

    const opacityFactor = Math.min(1, Math.max(0, masterOpacity / 100));
    for (const key of THEMATIC_KEYS) {
      const layerId = `layer-${key}`;
      if (!map.getLayer(layerId)) continue;
      const visible = viewMode === "heatmap" && layerVisibility[key];
      map.setLayoutProperty(layerId, "visibility", visible ? "visible" : "none");
      map.setPaintProperty(
        layerId,
        "raster-opacity",
        OVERLAY_BASE_OPACITY[key] * opacityFactor,
      );
    }

    if (map.getLayer("layer-rgb_dry_best")) {
      map.setLayoutProperty(
        "layer-rgb_dry_best",
        "visibility",
        viewMode === "swipe" ? "visible" : "none",
      );
    }
  }, [atlas, mapLoaded, viewMode, layerVisibility, masterOpacity]);

  // Animated target pin marker at current queried coordinate.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;

    if (!pinCoords) {
      pinMarkerRef.current?.remove();
      pinMarkerRef.current = null;
      return;
    }

    if (!pinMarkerRef.current) {
      pinMarkerRef.current = new maplibregl.Marker({
        element: createTargetPinElement(),
        anchor: "center",
      })
        .setLngLat([pinCoords.lon, pinCoords.lat])
        .addTo(map);
    } else {
      pinMarkerRef.current.setLngLat([pinCoords.lon, pinCoords.lat]);
    }
  }, [pinCoords, mapLoaded]);

  // Smooth flyTo when user picks a calibration preset, locality, URL permalink, or hotspot.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded || !flyTarget) return;
    map.flyTo({
      center: [flyTarget.lon, flyTarget.lat],
      zoom: flyTarget.zoom ?? Math.max(map.getZoom(), 13.6),
      duration: 900,
      essential: true,
    });
  }, [flyTarget, mapLoaded]);

  const rightOffsetPx = rightInspectorOpen ? 404 : 16;

  return (
    <section
      aria-label="Interactive Bengaluru flood map"
      data-inspector-open={rightInspectorOpen ? "true" : "false"}
      className="relative z-0 h-full w-full overflow-hidden bg-[#0A0C0F]"
    >
      <div ref={containerRef} className="h-full w-full" />

      {viewMode === "swipe" && atlas ? (
        <CurtainSwipeLayer
          baseMap={mapRef.current}
          atlas={atlas}
          basemapStyle={DARK_BASEMAP_STYLE}
          splitPct={splitPct}
          onSplitChange={setSplitPct}
          onMapClick={onMapClick}
          onHotspotSelect={onHotspotSelect}
          selectedHotspotId={selectedHotspotId}
          pinCoords={pinCoords}
          rightOffsetPx={rightOffsetPx}
        />
      ) : null}
    </section>
  );
}
