import { describe, expect, it } from "vitest";
import { distanceMeters, validateClockLocation } from "../src/domain/geofence.js";

describe("geofence validation", () => {
  it("calculates plausible geographic distance", () => {
    expect(distanceMeters(39, -76, 39.001, -76)).toBeGreaterThan(100);
    expect(distanceMeters(39, -76, 39.001, -76)).toBeLessThan(120);
  });

  it("accepts a sufficiently accurate event inside the radius", () => {
    expect(validateClockLocation({ latitude: 39.0001, longitude: -76, accuracyMeters: 10, propertyLatitude: 39, propertyLongitude: -76, radiusMeters: 150 }).validation).toBe("Valid");
  });

  it("routes denied, low-accuracy and outside events to explicit exceptions", () => {
    expect(validateClockLocation({ propertyLatitude: 39, propertyLongitude: -76, radiusMeters: 150 }).validation).toBe("LocationDenied");
    expect(validateClockLocation({ latitude: 39, longitude: -76, accuracyMeters: 250, propertyLatitude: 39, propertyLongitude: -76, radiusMeters: 150 }).validation).toBe("LowAccuracy");
    expect(validateClockLocation({ latitude: 39.01, longitude: -76, accuracyMeters: 10, propertyLatitude: 39, propertyLongitude: -76, radiusMeters: 150 }).validation).toBe("OutOfGeofence");
  });
});
