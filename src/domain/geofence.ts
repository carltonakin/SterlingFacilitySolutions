const EARTH_RADIUS_METERS = 6_371_000;
const radians = (degrees: number) => degrees * Math.PI / 180;

export function distanceMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const deltaLat = radians(lat2 - lat1);
  const deltaLon = radians(lon2 - lon1);
  const a = Math.sin(deltaLat / 2) ** 2
    + Math.cos(radians(lat1)) * Math.cos(radians(lat2)) * Math.sin(deltaLon / 2) ** 2;
  return EARTH_RADIUS_METERS * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function validateClockLocation(input: {
  latitude?: number;
  longitude?: number;
  accuracyMeters?: number;
  propertyLatitude?: number;
  propertyLongitude?: number;
  radiusMeters: number;
}) {
  if ([input.latitude, input.longitude, input.accuracyMeters].some((value) => value == null)) {
    return { validation: "LocationDenied" as const, distance: undefined };
  }
  if (input.accuracyMeters! > Math.max(input.radiusMeters, 200)) {
    return { validation: "LowAccuracy" as const, distance: undefined };
  }
  if (input.propertyLatitude == null || input.propertyLongitude == null) {
    return { validation: "NeedsSupervisor" as const, distance: undefined };
  }
  const distance = distanceMeters(
    input.latitude!, input.longitude!, input.propertyLatitude, input.propertyLongitude
  );
  return { validation: distance <= input.radiusMeters ? "Valid" as const : "OutOfGeofence" as const, distance };
}
