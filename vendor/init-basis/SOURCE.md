# Source of the vendored init basis

Source: the shared init basis of the service family, version 0.4.26.
Source commit: `bd75790ee348164d1b41e235ec652810696f2f90`.
Date vendored: 2026-11-21
Specification: the init specification, version 0.3.21.

Every payload file below is copied byte for byte from `init/basis/` at that commit, including the test vectors and their platform helper. Never edit these payloads in place; replace the vendored set from a reviewed source revision.

| Vendored path | SHA-256 |
| --- | --- |
| `basis.mjs` | `9d3278bc0fd27efeb3b5a9d48bf7193ce42bebeca06fa6cefce43cb324bb9732` |
| `driver.mjs` | `4d9d904166c6b6ae57e27142a199d872eab7a782a2bdf3d0e9c5c4b1439be9e8` |
| `examples/markers.json` | `440f26afd47fe1ba41a0fbfacaafdfc4a65108970393ec7b06a53fffc671f23c` |
| `test/vectors.json` | `a08c822bd0e62a7eaed0712e07a2cd1c80a770e61e3583d354cd1b3cd350e0af` |
| `test/platform.mjs` | `890383a3b6df49eee35640d7a1d9af2850745f100f387fda56be11a96c364409` |
| `test/basis.test.mjs` | `c815feca9337203723303a14f01153704f87a73b73384cdedaad0d9560b87be5` |
| `context.mjs` | `e8114a0957264c47944b3b3e0e4e9d088b1af7a55ff48d9d90ca452d7d280536` |
| `test/context-vectors.json` | `1d26dd8c35432f5e4061e8e2a09e2c46db66f76df1a0053e20ea78643e303145` |
| `test/windows.test.mjs` | `6d7322b5e15ad5f488208329be9477e06fecd633257cf0813be3dd2a7ca986a4` |

`examples/markers.json` registers both Sekundanten marker paths, so a folder holding the development seed marker `.sekundanten-workspace.json` is refused as an overlap.

The service carries only the Node engine (`basis.mjs`) and its payloads, pinned to the source commit above. Neither the Python engine nor its driver is shipped. `npm run test:basis` runs the unchanged test file restricted to its Node-runtime vectors. Python and cross-runtime conformance remain in the source suite. Existing configuration and migration declarations are retained; this update requires no workspace migration. Native Windows performance is unmeasured.

A proven interrupted local set-up can finish only after a fresh yes; box mode keeps its partial response.

The Node-only selection of `test/windows.test.mjs` runs with these vendored files alone; its injected platform checks do not establish a native Windows run. `test/resume.test.mjs` is not carried because it imports the unvendored conformance kit and adapter, and includes cross-runtime Python checks. The shared Node vectors include the resume cases.
