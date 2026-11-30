import { resolve } from "node:path";
import { loadCatalogue } from "../dist/catalogue.js";
import { DeliveryError } from "../dist/errors.js";
try {
  const path = process.argv[2];
  if (!path) throw new Error("A manifest path is required.");
  const catalogue = await loadCatalogue(resolve(path));
  const { release, releaseIdentity, purpose, available } = catalogue.discover();
  console.log(
    JSON.stringify(
      { ready: true, release, releaseIdentity, purpose, available },
      null,
      2,
    ),
  );
} catch (error) {
  console.error(
    error instanceof DeliveryError
      ? `${error.code}: ${error.message}`
      : "Bundle check failed. Supply a valid manifest path.",
  );
  process.exitCode = 1;
}
