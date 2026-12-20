import { useEffect, useMemo, useRef, useState } from "react";
import { Crosshair, MapPin, Search, X } from "lucide-react";
import type { BengaluruLocality } from "../types/atlas";
import { GLASS_POPOVER_SURFACE, TACTILE_BTN } from "../utils/uiStyles";

export const BENGALURU_LOCALITIES: BengaluruLocality[] = [
  {
    name: "Bellandur Lake",
    category: "Lake",
    lat: 12.9369,
    lon: 77.6685,
    keywords: ["bellandur", "wetland", "orr"],
  },
  {
    name: "Varthur Lake",
    category: "Lake",
    lat: 12.9482,
    lon: 77.7418,
    keywords: ["varthur", "hyacinth", "whitefield"],
  },
  {
    name: "Ulsoor Lake",
    category: "Lake",
    lat: 12.9818,
    lon: 77.6203,
    keywords: ["halasuru", "ulsoor"],
  },
  {
    name: "Ecospace Outer Ring Road",
    category: "Tech Corridor",
    lat: 12.9279,
    lon: 77.681,
    keywords: ["ecospace", "orr", "rmz", "bellandur"],
  },
  {
    name: "Indiranagar",
    category: "Neighborhood",
    lat: 12.9784,
    lon: 77.6408,
    keywords: ["100ft road", "cmh", "indiranagar"],
  },
  {
    name: "Whitefield",
    category: "Tech Corridor",
    lat: 12.9698,
    lon: 77.75,
    keywords: ["itpl", "whitefield", "hope farm"],
  },
  {
    name: "Marathahalli",
    category: "Neighborhood",
    lat: 12.9591,
    lon: 77.6974,
    keywords: ["orr", "bridge", "marathahalli"],
  },
  {
    name: "Sarjapur Road",
    category: "Tech Corridor",
    lat: 12.9116,
    lon: 77.6851,
    keywords: ["sarjapur", "kaikondrahalli", "doddakannelli"],
  },
  {
    name: "HSR Layout",
    category: "Neighborhood",
    lat: 12.9116,
    lon: 77.6389,
    keywords: ["hsr", "sector", "agara"],
  },
  {
    name: "Koramangala",
    category: "Neighborhood",
    lat: 12.9352,
    lon: 77.6245,
    keywords: ["koramangala", "sony world", "ejipura"],
  },
  {
    name: "Hebbal Lake",
    category: "Lake",
    lat: 13.0457,
    lon: 77.5882,
    keywords: ["hebbal", "flyover", "north bengaluru"],
  },
  {
    name: "Nagawara Lake",
    category: "Lake",
    lat: 13.0445,
    lon: 77.6064,
    keywords: ["nagawara", "lumbini", "manyata"],
  },
  {
    name: "Agara Lake",
    category: "Lake",
    lat: 12.9219,
    lon: 77.641,
    keywords: ["agara", "hsr", "orr"],
  },
  {
    name: "Kaikondrahalli Lake",
    category: "Lake",
    lat: 12.9163,
    lon: 77.6741,
    keywords: ["kaikondrahalli", "sarjapur", "kasavanahalli"],
  },
  {
    name: "KR Puram / Vengaiah Lake",
    category: "Lake",
    lat: 13.011,
    lon: 77.701,
    keywords: ["kr puram", "vengaiah", "krishnarajapura"],
  },
  {
    name: "Mahadevapura",
    category: "Tech Corridor",
    lat: 12.9918,
    lon: 77.6873,
    keywords: ["mahadevapura", "phoenix", "garudacharpalya"],
  },
  {
    name: "CV Raman Nagar",
    category: "Neighborhood",
    lat: 12.9855,
    lon: 77.6639,
    keywords: ["cv raman", "drdo", "kaggadasapura"],
  },
  {
    name: "Domlur",
    category: "Neighborhood",
    lat: 12.961,
    lon: 77.6387,
    keywords: ["domlur", "egl", "inner ring road"],
  },
  {
    name: "BTM Layout",
    category: "Neighborhood",
    lat: 12.9166,
    lon: 77.6101,
    keywords: ["btm", "silk board", "madiwala"],
  },
  {
    name: "Manyata Tech Park",
    category: "Tech Corridor",
    lat: 13.0458,
    lon: 77.6204,
    keywords: ["manyata", "nagawara", "thanisandra"],
  },
  {
    name: "Bagmane Tech Park",
    category: "Tech Corridor",
    lat: 12.9803,
    lon: 77.6619,
    keywords: ["bagmane", "cv raman nagar", "byrasandra"],
  },
  {
    name: "HAL Airport Road",
    category: "Tech Corridor",
    lat: 12.9585,
    lon: 77.663,
    keywords: ["hal", "airport road", "murugeshpalya"],
  },
  {
    name: "Yemalur",
    category: "Neighborhood",
    lat: 12.9462,
    lon: 77.6836,
    keywords: ["yemalur", "bellandur", "hal"],
  },
  {
    name: "Brookefield",
    category: "Neighborhood",
    lat: 12.9655,
    lon: 77.7176,
    keywords: ["brookefield", "kundalahalli", "itpl"],
  },
];

export function parseCoordinateInput(
  raw: string,
): { lat: number; lon: number } | null {
  const cleaned = raw.trim().replace(/^\((.*)\)$/, "$1").trim();
  const match =
    /^([+-]?\d+(?:\.\d+)?)\s*(?:,|\s|;)\s*([+-]?\d+(?:\.\d+)?)$/.exec(cleaned);
  if (!match) return null;

  const lat = Number(match[1]);
  const lon = Number(match[2]);
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < -90 ||
    lat > 90 ||
    lon < -180 ||
    lon > 180
  ) {
    return null;
  }
  return { lat, lon };
}

export function filterLocalities(rawQuery: string): BengaluruLocality[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return BENGALURU_LOCALITIES;

  const prefixMatches: BengaluruLocality[] = [];
  const substringMatches: BengaluruLocality[] = [];

  for (const loc of BENGALURU_LOCALITIES) {
    const nameLower = loc.name.toLowerCase();
    const catLower = loc.category.toLowerCase();
    const kwMatch = (loc.keywords ?? []).some((kw) =>
      kw.toLowerCase().includes(q),
    );
    if (nameLower.startsWith(q)) {
      prefixMatches.push(loc);
    } else if (nameLower.includes(q) || catLower.includes(q) || kwMatch) {
      substringMatches.push(loc);
    }
  }

  return [...prefixMatches, ...substringMatches];
}

interface LocalitySearchProps {
  onSelectLocation: (lat: number, lon: number, label?: string) => void;
}

export function LocalitySearch({ onSelectLocation }: LocalitySearchProps) {
  const [query, setQuery] = useState("");
  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const parsedCoords = useMemo(() => parseCoordinateInput(query), [query]);
  const matches = useMemo(
    () => (parsedCoords ? [] : filterLocalities(query)),
    [parsedCoords, query],
  );

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, []);

  const selectLocality = (loc: BengaluruLocality) => {
    setQuery(loc.name);
    setIsOpen(false);
    onSelectLocation(loc.lat, loc.lon, loc.name);
  };

  const selectCoords = (lat: number, lon: number) => {
    setIsOpen(false);
    onSelectLocation(lat, lon);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      setIsOpen(false);
      inputRef.current?.blur();
      return;
    }

    if (e.key === "ArrowDown") {
      e.preventDefault();
      setIsOpen(true);
      if (matches.length > 0) {
        setActiveIndex((idx) => (idx + 1) % matches.length);
      }
      return;
    }

    if (e.key === "ArrowUp") {
      e.preventDefault();
      setIsOpen(true);
      if (matches.length > 0) {
        setActiveIndex((idx) => (idx - 1 + matches.length) % matches.length);
      }
      return;
    }

    if (e.key === "Enter") {
      e.preventDefault();
      if (parsedCoords) {
        selectCoords(parsedCoords.lat, parsedCoords.lon);
        return;
      }
      if (matches.length > 0) {
        const chosen = matches[Math.min(activeIndex, matches.length - 1)];
        selectLocality(chosen);
      }
    }
  };

  const showDropdown = isOpen && (Boolean(parsedCoords) || matches.length > 0 || query.trim().length > 0);

  return (
    <div ref={rootRef} className="pointer-events-auto relative w-full">
      <div className="flex items-center gap-2 rounded-lg border border-white/[0.09] bg-[#1A1F27] px-2.5 py-2 transition-colors duration-150 hover:border-white/[0.18] focus-within:border-white/25 focus-within:ring-2 focus-within:ring-white/25">
        <Search
          className="h-3.5 w-3.5 shrink-0 text-[#9CA3AF]"
          strokeWidth={1.75}
          aria-hidden="true"
        />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-label="Search Bengaluru locality or paste coordinates"
          aria-expanded={showDropdown}
          aria-autocomplete="list"
          aria-controls="bengaluru-locality-listbox"
          value={query}
          onFocus={() => setIsOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            setIsOpen(true);
          }}
          onKeyDown={handleKeyDown}
          placeholder="Search a Bengaluru area, lake, or paste lat, lon..."
          className="w-full bg-transparent text-xs text-[#F3F4F6] placeholder-[#9CA3AF] focus:outline-none"
        />
        {query ? (
          <button
            type="button"
            onClick={() => {
              setQuery("");
              setIsOpen(true);
              inputRef.current?.focus();
            }}
            aria-label="Clear locality search"
            className={`rounded-lg p-0.5 text-[#9CA3AF] hover:bg-white/10 hover:text-white ${TACTILE_BTN}`}
          >
            <X className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
          </button>
        ) : null}
      </div>

      {showDropdown ? (
        <div
          id="bengaluru-locality-listbox"
          role="listbox"
          aria-label="Bengaluru locality matches"
          className={`zt-scroll absolute left-0 right-0 top-full z-50 mt-1.5 max-h-72 overflow-y-auto rounded-2xl p-1 ${GLASS_POPOVER_SURFACE}`}
        >
          {parsedCoords ? (
            <button
              type="button"
              role="option"
              aria-selected={true}
              onClick={() => selectCoords(parsedCoords.lat, parsedCoords.lon)}
              className={`flex w-full items-center justify-between rounded-lg bg-[#1A1F27] px-2.5 py-2 text-left text-xs text-[#F3F4F6] hover:bg-[#252B36] ${TACTILE_BTN}`}
            >
              <span className="flex items-center gap-2 font-medium">
                <Crosshair
                  className="h-3.5 w-3.5 shrink-0 text-[#F3F4F6]"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <span>Jump to coordinates</span>
              </span>
              <span className="font-mono text-[11px] tabular-nums text-[#9CA3AF]">
                {parsedCoords.lat.toFixed(4)}, {parsedCoords.lon.toFixed(4)}
              </span>
            </button>
          ) : matches.length > 0 ? (
            matches.map((loc, idx) => {
              const active = idx === activeIndex;
              return (
                <button
                  key={loc.name}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => selectLocality(loc)}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left ${TACTILE_BTN} ${
                    active
                      ? "bg-[#252B36] text-[#F3F4F6]"
                      : "text-[#F3F4F6] hover:bg-[#1A1F27]"
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <MapPin
                      className={`h-3.5 w-3.5 shrink-0 ${
                        loc.category === "Lake"
                          ? "text-blue-400"
                          : loc.category === "Tech Corridor"
                            ? "text-amber-400"
                            : "text-[#9CA3AF]"
                      }`}
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <div className="min-w-0">
                      <div className="truncate text-xs font-medium">{loc.name}</div>
                      <div className="text-[11px] text-[#9CA3AF]">{loc.category}</div>
                    </div>
                  </div>
                  <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-[#9CA3AF]">
                    {loc.lat.toFixed(3)}, {loc.lon.toFixed(3)}
                  </span>
                </button>
              );
            })
          ) : (
            <div className="px-3 py-2 text-xs text-[#9CA3AF]">
              No matching Bengaluru area. Try pasting{" "}
              <span className="font-mono text-[#F3F4F6]">lat, lon</span>.
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
