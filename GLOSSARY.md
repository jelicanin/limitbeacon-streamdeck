# LimitBeacon

LimitBeacon shows the quota and account activity that Codex reports. Two keys on the same account can show different values because each has its own selection.

## Quota selection

**Limit group** is a named set of limits for an account. A group can have a primary and a secondary **quota window**.

**Quota window** is a period with its own usage percentage and reset time. Primary and secondary describe positions within a **limit group**. Their durations can vary.

**Automatic** is the default choice of **limit group**. Fresh readings take priority. If all readings are invalid, only cached readings for groups in the response and for the same known account are eligible. In either case, Automatic prefers the Codex group, then the legacy group, then the first available group in stable order.

**First available** is a choice of **quota window** within the selected **limit group**. It prefers the primary window and falls back to the secondary window.

**Basis** is the portion of a **quota window** shown as a percentage. At 30% used, the remaining basis shows 70%.

## Reading the display

**Stale** means a previous reading is still visible because a fresh reading could not be obtained.

**Group unavailable** means the selected **limit group** is missing or has no usable reading.

**Usage unavailable** means the selected **limit group** returned a valid reading with no quota windows and **First available** could not find a window to display.

**Window unavailable** means the selected **limit group** has a reading but the requested **quota window** is missing.

**Usage blocked** means Codex has denied ordinary usage for the account. A **quota window** may still have quota remaining. If Codex omits permission on a later reading for the same known account, the display keeps the block and shows the age of the last confirmed denial.
