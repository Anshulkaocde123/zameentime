import { useEffect, useRef, useState, type CSSProperties } from "react";
import maplibregl, { type ImageSource, type StyleSpecification } from "maplibre-gl";
import { MoveHorizontal } from "lucide-react";
import type { AtlasResponse, LngLatTuple } from "../types/atlas";
import { formatSceneBadgeLabel } from "../utils/format";
import {
  createHotspotBadgeElement,
  createTargetPinElement,
} from "../utils/mapMarkers";

interface CurtainSwipeLayerProps {
  baseMap: maplibregl.Map | null;
  atlas: AtlasResponse;
  basemapStyle: StyleSpecification;
  splitPct: number;
  onSplitChange: (pct: number) => void;
  onMapClick: (lat: number, lon: number) => void;
  onHotspotSelect: (lat: number, lon: number, id: string) => void;
  selectedHotspotId: string | null;
  pinCoords: { lat: number; lon: number } | null;
  rightOffsetPx: number;
}

const GRID_SOURCE_ID = "swipe-grid-bounds";
const MONSOON_IMAGE_SOURCE_ID = "swipe-rgb-monsoon";
const HOTSPOTS_SOURCE_ID = "swipe-hotspots";

export function CurtainSwipeLayer({
  baseMap,
  atlas,
  basemapStyle,
  splitPct,
  onSplitChange,
  onMapClick,
  onHotspotSelect,
  selectedHotspotId,
  pinCoords,
  rightOffsetPx,
}: CurtainSwipeLayerProps) {
  const containerRef = useRef<HTMLElement | null>(null);
  const monsoonMapRef = useRef<maplibregl.Map | null>(null);
  const markerRef = useRef<maplibregl.Marker | null>(null);
  const hotspotBadgesRef = useRef<maplibregl.Marker[]>([]);
  const [monsoonLoaded, setMonsoonLoaded] = useState(false);

  const onMapClickRef = useRef(onMapClick);
  onMapClickRef.current = onMapClick;

  const onHotspotSelectRef = useRef(onHotspotSelect);
  onHotspotSelectRef.current = onHotspotSelect;

  // Mount secondary MapLibre map locked to baseMap camera.
  useEffect(() => {
    if (!baseMap || !containerRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: basemapStyle,
      center: baseMap.getCenter(),
      zoom: baseMap.getZoom(),
      bearing: baseMap.getBearing(),
      pitch: baseMap.getPitch(),
      attributionControl: false,
    });

    monsoonMapRef.current = map;

    let syncing = false;
    const syncToMonsoon = () => {
      if (syncing || !monsoonMapRef.current) return;
      syncing = true;
      try {
        map.jumpTo({
          center: baseMap.getCenter(),
          zoom: baseMap.getZoom(),
          bearing: baseMap.getBearing(),
          pitch: baseMap.getPitch(),
        });
      } finally {
        syncing = false;
      }
    };

    const syncToBase = () => {
      if (syncing) return;
      syncing = true;
      try {
        baseMap.jumpTo({
          center: map.getCenter(),
          zoom: map.getZoom(),
          bearing: map.getBearing(),
          pitch: map.getPitch(),
        });
      } finally {
        syncing = false;
      }
    };

    baseMap.on("move", syncToMonsoon);
    map.on("move", syncToBase);

    map.on("load", () => {
      setMonsoonLoaded(true);
    });

    map.on("click", (e) => {
      const candidateLayers = ["swipe-hotspot-core", "swipe-hotspot-glow"].filter((id) =>
        Boolean(map.getLayer(id)),
      );
      if (candidateLayers.length > 0) {
        const features = map.queryRenderedFeatures(e.point, {
          layers: candidateLayers,
        });
        if (features.length > 0) {
          const props = features[0].properties;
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

    map.on("mouseenter", "swipe-hotspot-core", () => {
      map.getCanvas().style.cursor = "pointer";
    });
    map.on("mouseleave", "swipe-hotspot-core", () => {
      map.getCanvas().style.cursor = "";
    });

    const resizeObserver = new ResizeObserver(() => {
      map.resize();
    });
    resizeObserver.observe(containerRef.current);

    return () => {
      resizeObserver.disconnect();
      baseMap.off("move", syncToMonsoon);
      map.off("move", syncToBase);
      hotspotBadgesRef.current.forEach((m) => m.remove());
      hotspotBadgesRef.current = [];
      markerRef.current?.remove();
      markerRef.current = null;
      setMonsoonLoaded(false);
      map.remove();
      monsoonMapRef.current = null;
    };
  }, [baseMap, basemapStyle]);

  // Mount/update rgb_monsoon_best image source, grid outline, and hotspots.
  useEffect(() => {
    const map = monsoonMapRef.current;
    if (!map || !monsoonLoaded) return;

    const { overlay_corners: c, overlay_urls: urls, hotspots } = atlas;
    const coords: [LngLatTuple, LngLatTuple, LngLatTuple, LngLatTuple] = [
      c.top_left,
      c.top_right,
      c.bottom_right,
      c.bottom_left,
    ];

    const existingImg = map.getSource(MONSOON_IMAGE_SOURCE_ID) as ImageSource | undefined;
    if (existingImg) {
      existingImg.updateImage({ url: urls.rgb_monsoon_best, coordinates: coords });
    } else {
      map.addSource(MONSOON_IMAGE_SOURCE_ID, {
        type: "image",
        url: urls.rgb_monsoon_best,
        coordinates: coords,
      });
      map.addLayer({
        id: "swipe-rgb-monsoon-layer",
        type: "raster",
        source: MONSOON_IMAGE_SOURCE_ID,
        paint: {
          "raster-opacity": 1,
          "raster-resampling": "linear",
          "raster-fade-duration": 0,
        },
      });
    }

    type GeoJsonData = Parameters<maplibregl.GeoJSONSource["setData"]>[0];

    const outlineData: GeoJsonData = {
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
    const gridSrc = map.getSource(GRID_SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
    if (gridSrc) {
      gridSrc.setData(outlineData);
    } else {
      map.addSource(GRID_SOURCE_ID, { type: "geojson", data: outlineData });
      map.addLayer({
        id: "swipe-grid-outline",
        type: "line",
        source: GRID_SOURCE_ID,
        paint: {
          "line-color": "#9CA3AF",
          "line-width": 1.25,
          "line-dasharray": [4, 4],
          "line-opacity": 0.45,
        },
      });
    }

    const hotspotData: GeoJsonData = {
      type: "FeatureCollection",
      features: hotspots.map((hs, idx) => ({
        type: "Feature",
        properties: {
          id: hs.id,
          rank: idx + 1,
          centroid_lat: hs.centroid_lat,
          centroid_lon: hs.centroid_lon,
          selected: hs.id === selectedHotspotId,
        },
        geometry: {
          type: "Point",
          coordinates: [hs.centroid_lon, hs.centroid_lat],
        },
      })),
    };
    const hsSrc = map.getSource(HOTSPOTS_SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
    if (hsSrc) {
      hsSrc.setData(hotspotData);
    } else {
      map.addSource(HOTSPOTS_SOURCE_ID, { type: "geojson", data: hotspotData });
      map.addLayer({
        id: "swipe-hotspot-glow",
        type: "circle",
        source: HOTSPOTS_SOURCE_ID,
        paint: {
          "circle-radius": ["case", ["get", "selected"], 15, 11],
          "circle-color": "#f59e0b",
          "circle-opacity": ["case", ["get", "selected"], 0.35, 0.22],
        },
      });
      map.addLayer({
        id: "swipe-hotspot-core",
        type: "circle",
        source: HOTSPOTS_SOURCE_ID,
        paint: {
          "circle-radius": ["case", ["get", "selected"], 6, 4.5],
          "circle-color": ["case", ["get", "selected"], "#fde047", "#fbbf24"],
          "circle-stroke-color": "#060911",
          "circle-stroke-width": 1.5,
        },
      });
    }
  }, [atlas, monsoonLoaded, selectedHotspotId]);

  // Render hotspot rank badges on monsoon side too so they remain visible across the curtain.
  useEffect(() => {
    const map = monsoonMapRef.current;
    hotspotBadgesRef.current.forEach((m) => m.remove());
    hotspotBadgesRef.current = [];
    if (!map || !monsoonLoaded) return;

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
  }, [atlas, monsoonLoaded, selectedHotspotId]);

  // Synchronize target crosshair marker onto monsoonMap so it never disappears behind the clip.
  useEffect(() => {
    const map = monsoonMapRef.current;
    if (!map || !monsoonLoaded) return;

    if (!pinCoords) {
      markerRef.current?.remove();
      markerRef.current = null;
      return;
    }

    if (!markerRef.current) {
      markerRef.current = new maplibregl.Marker({
        element: createTargetPinElement(),
        anchor: "center",
      })
        .setLngLat([pinCoords.lon, pinCoords.lat])
        .addTo(map);
    } else {
      markerRef.current.setLngLat([pinCoords.lon, pinCoords.lat]);
    }
  }, [pinCoords, monsoonLoaded]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();

    const updateFromClientX = (clientX: number) => {
      const pct = Math.min(98, Math.max(2, (clientX / window.innerWidth) * 100));
      onSplitChange(Number(pct.toFixed(2)));
    };

    updateFromClientX(e.clientX);

    const onMove = (moveEvent: PointerEvent) => {
      updateFromClientX(moveEvent.clientX);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 10 : 2;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      onSplitChange(Math.max(2, splitPct - step));
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      onSplitChange(Math.min(98, splitPct + step));
    } else if (e.key === "Home") {
      e.preventDefault();
      onSplitChange(5);
    } else if (e.key === "End") {
      e.preventDefault();
      onSplitChange(95);
    }
  };

  const rawDryLabel = formatSceneBadgeLabel(
    atlas.summary?.clearest_dry_scene,
    "Dry Season · Apr 2025",
  );
  const dryBadge = rawDryLabel.replace(/^Dry\b(?!\s+Season)/, "Dry Season");
  const monsoonBadge = formatSceneBadgeLabel(
    atlas.summary?.clearest_monsoon_scene,
    "Monsoon · Oct 2026",
  );

  const swipeRightStyle = {
    "--zt-swipe-right": `${rightOffsetPx}px`,
  } as CSSProperties;

  return (
    <>
      <section
        ref={containerRef}
        className="absolute inset-0 z-10"
        style={{ clipPath: `inset(0 0 0 ${splitPct}%)` }}
        aria-label="Monsoon true-color satellite layer"
      />

      <div
        className="pointer-events-none fixed bottom-[140px] left-14 z-20 transition-all duration-200 md:bottom-auto md:left-4 md:top-[264px] lg:top-[208px]"
      >
        <div className="flex items-center gap-1.5 rounded-full border border-white/[0.09] bg-[#12151A]/92 px-2.5 py-1 text-[11px] font-medium tabular-nums text-[#F3F4F6] shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_6px_20px_rgba(0,0,0,0.4)] backdrop-blur-md md:gap-2 md:px-3 md:py-1.5 md:text-xs">
          <span className="h-2 w-2 shrink-0 rounded-full bg-amber-400" />
          <span className="whitespace-nowrap tracking-tight">{dryBadge}</span>
        </div>
      </div>

      <div
        className="pointer-events-none fixed bottom-[140px] right-3 z-20 transition-all duration-200 md:bottom-auto md:right-[var(--zt-swipe-right)] md:top-[108px]"
        style={swipeRightStyle}
      >
        <div className="flex items-center gap-1.5 rounded-full border border-white/[0.09] bg-[#12151A]/92 px-2.5 py-1 text-[11px] font-medium tabular-nums text-[#F3F4F6] shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_6px_20px_rgba(0,0,0,0.4)] backdrop-blur-md md:gap-2 md:px-3 md:py-1.5 md:text-xs">
          <span className="h-2 w-2 shrink-0 rounded-full bg-blue-400" />
          <span className="whitespace-nowrap tracking-tight">{monsoonBadge}</span>
        </div>
      </div>

      <div
        className="pointer-events-none fixed inset-y-0 z-20"
        style={{ left: `${splitPct}%` }}
      >
        <div className="h-full w-px -translate-x-1/2 bg-white/55 shadow-[0_0_8px_rgba(0,0,0,0.65)]" />

        <div
          role="slider"
          tabIndex={0}
          aria-label="Dry versus Monsoon satellite curtain slider"
          aria-valuemin={2}
          aria-valuemax={98}
          aria-valuenow={Math.round(splitPct)}
          onPointerDown={handlePointerDown}
          onKeyDown={handleKeyDown}
          className="pointer-events-auto touch-none absolute top-1/2 flex h-11 w-8 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize items-center justify-center rounded-full border border-white/25 bg-[#12151A]/95 text-[#F3F4F6] shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_8px_24px_rgba(0,0,0,0.55)] backdrop-blur-md transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
        >
          <MoveHorizontal className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
        </div>

        <div className="pointer-events-none absolute left-1/2 top-[calc(50%+30px)] -translate-x-1/2 whitespace-nowrap rounded-full border border-white/[0.09] bg-[#12151A]/90 px-2.5 py-0.5 text-[11px] font-medium text-[#9CA3AF] shadow-md backdrop-blur-md">
          Drag to compare
        </div>
      </div>
    </>
  );
}
