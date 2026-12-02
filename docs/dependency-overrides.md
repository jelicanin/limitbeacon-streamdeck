# Dependency override history

`@elgato/utils` 0.6.2 declared Zod 3, which included an affected version of
the Zod 4 mini API used by that package. LimitBeacon previously overrode this
dependency to Zod 4.6.6 to address
[GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5).

The override was outside Elgato's declared range. Stream Deck SDK 3.0.7 uses
`@elgato/utils` 0.7.1, which declares Zod 4.6.7 or later. The override is no
longer needed; the lockfile resolves Zod 4.6.7 within the upstream range.
