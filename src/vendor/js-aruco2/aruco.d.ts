/** The parts of js-aruco2 the app uses: marker codes and the detector (see README.md). */
export interface ArucoPoint {
  x: number;
  y: number;
}

export interface ArucoMarker {
  id: number;
  corners: ArucoPoint[];
  hammingDistance: number;
}

export interface ArucoDictionary {
  /** One string of '0' and '1' per marker, row by row; '1' is a white cell. */
  codeList: string[];
  markSize: number;
}

export interface ArucoDetector {
  detect(image: { width: number; height: number; data: Uint8ClampedArray | number[] }): ArucoMarker[];
}

export declare const AR: {
  Dictionary: new (name: string) => ArucoDictionary;
  Detector: new (config?: { dictionaryName?: string; maxHammingDistance?: number }) => ArucoDetector;
};
