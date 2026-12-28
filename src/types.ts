export type AnalysisMode = 'auto' | 'local_ocr' | 'exif_only';

export type DetectionMethod = 'exif' | 'visual' | 'ocr_map';

export type ConfidenceLevel = 'high' | 'medium' | 'low';

export type MapLayerKey = 'street' | 'satellite' | 'terrain';

export interface ExifMetadata {
  hasGps: boolean;
  latitude: number | null;
  longitude: number | null;
  altitude: number | null;
  heading: number | null;
  dateTime: string | null;
  cameraMake: string | null;
  cameraModel: string | null;
  lensModel: string | null;
  focalLength: string | null;
  iso: number | null;
  exposureTime: string | null;
  fNumber: string | null;
  software: string | null;
  width: number | null;
  height: number | null;
  orientation: number | null;
  hasAnyExif: boolean;
  fileName: string;
  fileSizeBytes: number;
  mimeType: string;
  likelyStripped: boolean;
}

export interface ReverseAddress {
  displayName: string;
  road: string | null;
  neighbourhood: string | null;
  suburb: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
  postcode: string | null;
}

export interface PlaceCandidate {
  name: string;
  displayName: string;
  city: string;
  country: string;
  latitude: number;
  longitude: number;
  radiusMeters: number;
  source: 'photon' | 'nominatim' | 'overpass' | 'landmark';
  queryUsed: string;
}

export type SceneType =
  | 'building'
  | 'cemetery'
  | 'nature'
  | 'water'
  | 'unknown';

export interface PixelScanReport {
  width: number;
  height: number;
  pixelsScanned: number;
  cells: number;
  sceneType: SceneType;
  sceneLabel: string;
  buildingPercent: number;
  skyPercent: number;
  greenPercent: number;
  stonePercent: number;
  edgePercent: number;
  textPercent: number;
  patternPercent: number;
  towerPeaks: number;
  towerLabel: string;
  cemeteryScore: number;
  keywords: string[];
  summary: string;
}

export interface NearbyPhoto {
  title: string;
  thumbUrl: string;
  pageUrl: string;
  author: string;
}

export interface VisualClue {
  category: string;
  observation: string;
}

export interface AlternativeLocation {
  label: string;
  city: string;
  country: string;
  latitude: number;
  longitude: number;
  radiusMeters: number;
  reason: string;
  source?: 'ai' | 'photon' | 'nominatim' | 'overpass';
}

export interface PlaceSuggestion {
  label: string;
  city: string;
  country: string;
  latitude: number;
  longitude: number;
  radiusMeters: number;
  reason: string;
  source?: 'ai' | 'photon' | 'nominatim' | 'overpass';
}

export interface VisualAnalysisResult {
  found: boolean;
  country: string;
  city: string;
  district: string;
  landmark: string;
  latitude: number | null;
  longitude: number | null;
  radiusMeters: number;
  confidence: ConfidenceLevel;
  confidenceLabel: string;
  summary: string;
  clues: VisualClue[];
  alternatives: AlternativeLocation[];
  candidates?: PlaceSuggestion[];
  detectedTexts: string[];
  searchQueries: string[];
  verifiedPlaces: PlaceCandidate[];
  searchQuery: string;
  honestNote: string;
}

export interface AnalysisRecord {
  id: string;
  createdAt: string;
  fileName: string;
  thumbnailDataUrl: string;
  method: DetectionMethod;
  countryHint: string;
  cityHint: string;
  extraHint: string;
  title: string;
  subtitle: string;
  latitude: number | null;
  longitude: number | null;
  radiusMeters: number;
  confidence: ConfidenceLevel;
  confidenceLabel: string;
  exif: ExifMetadata;
  address: ReverseAddress | null;
  visual: VisualAnalysisResult | null;
  ocrTexts: string[];
  verifiedPlaces: PlaceCandidate[];
}

export interface AiDetectionResult {
  /** Final AI probability in percent (1..99), or null when no model could run. */
  aiPercent: number | null;
  verdict: 'ai' | 'unsure' | 'real';
  verdictLabel: string;
  pixelPercent: number | null;
  tamarilloPercent: number | null;
  pePercent: number | null;
  metadataFlags: string[];
  filenameHint: string | null;
  cameraEvidence: string | null;
  stripped: boolean;
  note: string;
  modelWarning: string | null;
}

export interface MapTarget {
  label: string;
  subtitle?: string;
  latitude: number;
  longitude: number;
  radiusMeters: number;
  isPrimary: boolean;
  isExif: boolean;
}
