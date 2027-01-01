// SQL fragments for the indexed geo columns on `files`.
//
// `geoLat` and `geoLon` are VIRTUAL generated columns backed by the
// `files_accountId_geo` index (see sql/init-0021.sql). They read GPS
// coordinates from the JSON `info` column, supporting both the decimal format
// (info.exif.GPSInfo.GPSLatitudeDecimal / GPSLongitudeDecimal) and the legacy
// DMS arrays (GPSLatitude = [D, M, S] with GPSLatitudeRef / GPSLongitudeRef).
// Malformed, empty or NULL `info` rows yield NULL.

export const GEO_LAT_EXPR = "geoLat";

export const GEO_LON_EXPR = "geoLon";

export const GEO_PRESENT_CONDITION = "geoLat IS NOT NULL AND geoLon IS NOT NULL";

export interface GeoBox {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
}

export function isValidGeoBox(box: any): box is GeoBox {
  if (box === null || box === undefined) {
    return false;
  }
  const { minLat, maxLat, minLon, maxLon } = box;
  if (
    typeof minLat !== "number" ||
    typeof maxLat !== "number" ||
    typeof minLon !== "number" ||
    typeof maxLon !== "number" ||
    ![minLat, maxLat, minLon, maxLon].every(Number.isFinite)
  ) {
    return false;
  }
  return (
    minLat >= -90 &&
    maxLat <= 90 &&
    minLon >= -180 &&
    maxLon <= 180 &&
    minLat < maxLat &&
    minLon < maxLon
  );
}

// Returns an additional WHERE fragment (starting with " AND ") and the
// associated parameter list, restricting results to the bounding box and
// to files that actually have GPS data.
export function buildGeoBoxConditionSql(box: GeoBox): {
  sql: string;
  params: any[];
} {
  const sql =
    ` AND ${GEO_PRESENT_CONDITION} ` +
    ` AND ${GEO_LAT_EXPR} BETWEEN ? AND ? ` +
    ` AND ${GEO_LON_EXPR} BETWEEN ? AND ? `;
  return {
    sql,
    params: [box.minLat, box.maxLat, box.minLon, box.maxLon],
  };
}
