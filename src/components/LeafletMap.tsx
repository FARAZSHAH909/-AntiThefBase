"use client";

import React, { useEffect, useRef } from "react";
import type LType from "leaflet";
import { formatDateTime } from "@/lib/firebase";

export interface MapPoint {
  lat: number;
  lng: number;
  accuracy: number;
  provider: string;
  battery: number;
  network: string;
  trigger: string;
  model?: string;
  timestamp: number;
  isClockValid: boolean;
  source?: string;
  relayedFrom?: string;
  relayVerified?: boolean;
}

const TILE_URLS: Record<string, [string, string]> = {
  hybrid: ["https://mt1.google.com/vt/lyrs=y&x={x}&y={y}&z={z}", "Google Hybrid"],
  streets: ["https://mt1.google.com/vt/lyrs=m&x={x}&y={y}&z={z}", "Google Maps"],
  satellite: ["https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}", "Google Satellite"],
  dark: ["https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png", "&copy; OpenStreetMap &copy; CARTO"],
};

function escapeHtml(raw: unknown): string {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

interface Props {
  points: MapPoint[];
  layer: string;
  follow: boolean;
  showTrail: boolean;
  height?: number | string;
  accentColor?: string;
  playbackIdx?: number | null;
  focusPoint?: { lat: number; lng: number; label: string } | null;
  fitSignal?: number;
  isRelay?: boolean;
}

export default function LeafletMap({
  points,
  layer,
  follow,
  showTrail,
  height = 420,
  accentColor = "#10b981",
  playbackIdx = null,
  focusPoint = null,
  fitSignal = 0,
  isRelay = false,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<LType.Map | null>(null);
  const tileRef = useRef<LType.TileLayer | null>(null);
  const groupRef = useRef<LType.LayerGroup | null>(null);
  const playMarkerRef = useRef<LType.CircleMarker | null>(null);
  const hasCenteredRef = useRef(false);
  const leafletRef = useRef<typeof LType | null>(null);

  useEffect(() => {
    let mounted = true;
    (async () => {
      const L = (await import("leaflet")).default;
      if (!mounted || !containerRef.current || mapRef.current) return;
      leafletRef.current = L;
      const [url, attr] = TILE_URLS[layer] || TILE_URLS.hybrid;
      const tile = L.tileLayer(url, { maxZoom: 21, attribution: attr });
      const map = L.map(containerRef.current, {
        center: [24.8607, 67.0011],
        zoom: 12,
        zoomControl: true,
        layers: [tile],
      });
      tileRef.current = tile;
      mapRef.current = map;
      groupRef.current = L.layerGroup().addTo(map);
      setTimeout(() => map.invalidateSize(), 150);
    })();
    return () => {
      mounted = false;
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
        groupRef.current = null;
        tileRef.current = null;
        playMarkerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const L = leafletRef.current;
    const map = mapRef.current;
    if (!L || !map) return;
    if (tileRef.current) map.removeLayer(tileRef.current);
    const [url, attr] = TILE_URLS[layer] || TILE_URLS.hybrid;
    tileRef.current = L.tileLayer(url, { maxZoom: 21, attribution: attr }).addTo(map);
  }, [layer]);

  useEffect(() => {
    const map = mapRef.current;
    if (map) {
      setTimeout(() => map.invalidateSize(), 150);
    }
  }, [height]);

  useEffect(() => {
    const L = leafletRef.current;
    const map = mapRef.current;
    const group = groupRef.current;
    if (!L || !map || !group) return;

    group.clearLayers();
    if (!points.length) return;

    if (showTrail && points.length > 1) {
      L.polyline(
        points.map((p) => [p.lat, p.lng] as [number, number]),
        { color: accentColor, weight: isRelay ? 4 : 3.5, opacity: 0.9, dashArray: isRelay ? "7 6" : "6 6" }
      ).addTo(group);
    }

    const step = Math.max(1, Math.floor(points.length / 120));
    points.forEach((p, idx) => {
      const isLatest = idx === points.length - 1;
      const isStart = isRelay && idx === 0;
      if (!isLatest && !isStart && (!showTrail || idx % step !== 0)) return;

      const safeLat = Number(p.lat);
      const safeLng = Number(p.lng);
      const mapsHref = Number.isFinite(safeLat) && Number.isFinite(safeLng)
        ? `https://www.google.com/maps?q=${encodeURIComponent(`${safeLat},${safeLng}`)}`
        : "#";
      const popup = `<div style="color:#0f172a;font-size:12px;line-height:1.45;">
        <b>${isLatest ? (isRelay ? "Latest Relay Fix" : "Live Location") : isStart ? "Start Point" : `Point #${idx + 1}`}</b>
        ${isRelay ? `<br><span style="color:#0284c7;font-weight:700;">${p.relayVerified ? "VERIFIED KEY" : "VIA SMS RELAY"}</span>` : ""}
        ${p.relayedFrom ? `<br>From: <b>${escapeHtml(p.relayedFrom)}</b>` : ""}
        <br>Time: ${escapeHtml(formatDateTime(p.timestamp))}
        <br>Battery: ${p.battery >= 0 ? `${escapeHtml(p.battery)}%` : "--"} • ${escapeHtml(p.network)}
        <br><a href="${mapsHref}" target="_blank" rel="noopener noreferrer">Open Google Maps</a>
      </div>`;

      if (isLatest) {
        if (!isRelay && p.accuracy > 0) {
          L.circle([p.lat, p.lng], {
            radius: Math.min(p.accuracy, 500),
            color: accentColor,
            fillColor: accentColor,
            fillOpacity: 0.14,
            weight: 1.5,
          }).addTo(group);
        }
        const icon = L.divIcon({
          className: "stealth-live-marker",
          html: `<div style="position:relative;width:28px;height:28px;display:flex;align-items:center;justify-content:center;">
            <span style="position:absolute;width:28px;height:28px;border-radius:9999px;background:${isRelay ? "rgba(56,189,248,0.38)" : "rgba(16,185,129,0.35)"};animation:stealthPulsePing 1.6s cubic-bezier(0,0,0.2,1) infinite;"></span>
            <span style="position:relative;width:14px;height:14px;border-radius:9999px;background:${accentColor};border:3px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,0.45);"></span>
          </div>`,
          iconSize: [28, 28],
          iconAnchor: [14, 14],
        });
        L.marker([p.lat, p.lng], { icon }).bindPopup(popup).addTo(group);
      } else if (isStart) {
        const startIcon = L.divIcon({
          className: "relay-start-marker",
          html: `<div style="width:22px;height:22px;border-radius:9999px;background:#10b981;border:2px solid #fff;color:#fff;font-size:11px;font-weight:800;display:flex;align-items:center;justify-content:center;box-shadow:0 2px 6px rgba(0,0,0,0.4);">S</div>`,
          iconSize: [22, 22],
          iconAnchor: [11, 11],
        });
        L.marker([p.lat, p.lng], { icon: startIcon }).bindPopup(popup).addTo(group);
      } else {
        L.circleMarker([p.lat, p.lng], {
          radius: 4.5,
          color: accentColor,
          fillColor: isRelay ? "#0c4a6e" : "#065f46",
          fillOpacity: 0.9,
          weight: 2,
        }).bindPopup(popup).addTo(group);
      }
    });

    if (follow || !hasCenteredRef.current) {
      hasCenteredRef.current = true;
      const latest = points[points.length - 1];
      if (isRelay && points.length > 1) {
        map.fitBounds(L.latLngBounds(points.map((p) => [p.lat, p.lng] as [number, number])), { padding: [36, 36], maxZoom: 16 });
      } else {
        map.setView([latest.lat, latest.lng], Math.max(map.getZoom(), 16), { animate: true });
      }
    }
  }, [points, showTrail, follow, accentColor, isRelay]);

  useEffect(() => {
    const L = leafletRef.current;
    const map = mapRef.current;
    if (!L || !map || playbackIdx === null || !points[playbackIdx]) return;
    const p = points[playbackIdx];
    if (!playMarkerRef.current) {
      playMarkerRef.current = L.circleMarker([p.lat, p.lng], {
        radius: 9,
        color: "#fff",
        fillColor: "#f59e0b",
        fillOpacity: 0.95,
        weight: 3,
      }).addTo(map);
    } else {
      playMarkerRef.current.setLatLng([p.lat, p.lng]);
    }
    map.panTo([p.lat, p.lng], { animate: true, duration: 0.25 });
  }, [playbackIdx, points]);

  useEffect(() => {
    const L = leafletRef.current;
    const map = mapRef.current;
    if (!L || !map || !focusPoint) return;
    map.invalidateSize();
    map.setView([focusPoint.lat, focusPoint.lng], 17, { animate: true });
    L.popup()
      .setLatLng([focusPoint.lat, focusPoint.lng])
      .setContent(`<div style="color:#0f172a;font-size:12px;">${escapeHtml(focusPoint.label)}</div>`)
      .openOn(map);
  }, [focusPoint]);

  useEffect(() => {
    const L = leafletRef.current;
    const map = mapRef.current;
    if (!L || !map || fitSignal === 0 || !points.length) return;
    if (points.length > 1) {
      map.fitBounds(L.latLngBounds(points.map((p) => [p.lat, p.lng] as [number, number])), { padding: [36, 36], maxZoom: 17 });
    } else {
      map.setView([points[0].lat, points[0].lng], 16, { animate: true });
    }
  }, [fitSignal, points]);

  return (
    <div
      ref={containerRef}
      style={{ width: "100%", height: typeof height === "number" ? `${height}px` : height, background: "#0b1220" }}
    />
  );
}
