# Shadow-input audit (task 8.1, "Step 3")

All runtime numbers are **desktop simulation** (headless Chrome, RTX 4070 Ti SUPER, CDP mobile emulation). Build under test: d7e2df2 plus the uncommitted Step 1 (side-split) and Step 2 (DPR race) changes. Raw data:
- `out/pre-freeze-shadowaudit.json`: before the freeze
- `out/post-freeze-shadowaudit.json` and `out/post-freeze-mobile-detail-shadowaudit.json`: after the freeze

Command: `node cdp.mjs shadowaudit --vps=mobile,desktop --ctx=1 --tag=<tag>`. This is a new harness-only mode in `cdp.mjs`; no app code is involved.

## Verdict

Nothing that feeds the shadow depth maps changes across the 9 chapters, during scrolling, on resize or across a context loss/restore. No mesh casts a shadow, so all three maps only ever hold the cleared far depth. Freezing is safe. As a safety net, the freeze still re-checks a per-frame signature of every depth-map input, so a future change to lights or casters re-arms it automatically.

## 1. Code audit

| Light (Environment.tsx) | Position | Depth-map params | What changes with scroll/time |
|---|---|---|---|
| Key point light (`keyRef`) | `[0.5, 4.2, 1.2]`, constant JSX prop | distance 18, mapSize 2048², bias −0.0004 | `intensity` only (`light.key` track) |
| Front spot (`headlampsRef`) | `[-0.8, 1.6, 4.2]`, constant | angle π/3.8, penumbra 1, distance 12, mapSize 1024², bias −0.0001; target = default, **not in the scene** (identity matrixWorld, origin) | `intensity` only (`light.headlamps`) |
| Centre strip point light (index 3 of 7) | group `[0, 8.98, 0]` + `[0, -0.3, 0]`, constant | distance 22, mapSize 1024², bias −0.0005; `castShadow={i === 3}` is a compile-time constant | `intensity` only (`light.key`) |

- **Timeline channels** (`src/experience/core/types.ts`): `LightChannel = light.${LightId}`. The only consumers are the two `useFrame`s in `Environment.tsx`, and both write only `.intensity`, `emissiveIntensity` and `scene.environmentIntensity`. All 9 chapter files (`00-open` … `08-ignition`) define only `light.ambient`, `light.key`, `light.headlamps` and `light.floor` tracks. No track drives a light's position, target, distance, decay, angle, penumbra, mapSize, castShadow or visibility. Intensity and color do not enter the depth maps; they apply only when receivers are shaded.
- **Casters**: no mesh in `src/` sets `castShadow`. The GLB loader leaves `castShadow = false`, and `HeroVehicle` never sets it. Only the 6 bay shell planes set `receiveShadow`. The car rig (`rig.*` channels) moves and rotates every frame while scrolling, but it is not a caster, so its motion is irrelevant to the maps. The anchor loop (doors, wheels and so on) is a no-op today: the `nodeMapping` names do not exist in the GLB. Even if it worked, those nodes are not casters.
- **Conditional mounting**: everything inside `<Canvas>` is static: `Director`, `CameraManager`, and inside `<Suspense>`, `Environment` (lights, bay, `Effects`) and `HeroVehicle`. Nothing mounts or unmounts per chapter. Nothing in `src/components/3d` writes `.visible`, `castShadow`, `add` or `remove` at runtime.
- **R3F `shadows`**: this sets `type = PCFSoftShadowMap` and `needsUpdate = true` once, at configure time. three 0.186 converts PCFSoft to PCF on the first effective pass (measured `type: 1`). R3F only re-applies this if the `shadows` prop changes.
- **drei `MeshReflectorMaterial`** (`core/MeshReflectorMaterial.js:157-167`) saves `gl.shadowMap.autoUpdate`, sets it to `false` for its virtual render, then restores it. It never touches `needsUpdate`.
  - `WebGLShadowMap.render` (three `src/renderers/webgl/WebGLShadowMap.js`) returns early when `enabled === false`, or when `autoUpdate === false && needsUpdate === false`, or when there are no shadow lights. In the last case `needsUpdate` is **not** cleared.
  - Otherwise it renders every light whose `shadow.autoUpdate || shadow.needsUpdate` holds, then clears `shadow.needsUpdate` and `scope.needsUpdate` (lines 370 and 376).
  - Consequence in F: shadow maps are rendered only in the composer's main scene pass. The reflector always samples the maps left by the previous main pass. The only exception is the very first frame, where the reflector consumes R3F's configure-time `needsUpdate`.
- **Context restore** (`WebGLRenderer.js:1123-1141`): three **creates a new `WebGLShadowMap` instance** and copies `enabled`, `autoUpdate`, `needsUpdate` and `type` onto it. The GPU maps come back empty. A frozen map therefore needs an explicit re-arm, and code must not cache the `gl.shadowMap` object.

## 2. Runtime audit

**What was sampled.** For every rAF frame, right after the main scene render (the composer input), the mode records:
- every shadow-casting light's matrixWorld, target matrixWorld (and whether the target is in the scene), angle, penumbra, distance, decay, `shadow.mapSize`, bias, normalBias, radius, focus, shadow-camera type/near/far/fov/aspect/projection matrix, `visible`, `castShadow`, layers and the allocated map size
- the visible caster set (ids and matrixWorld)
- the shadowMap `enabled`, `type` and `autoUpdate` flags, and the camera layers

Everything except intensity goes into a key. A separate key of intensities only serves as a sensitivity control. `renderer.shadowMap.render` is wrapped to count effective passes (enabled, (autoUpdate or needsUpdate), lights > 0), split into reflector and other renders, plus the draw calls issued inside them ("depth draws").

**Sequence**, per viewport:
1. load
2. the 11 shot positions (1.5 s settle + 1.5 s idle each)
3. back to the top
4. slow full scroll down at 400 px/s
5. fast full scroll up at 3000 px/s
6. resize to swapped width/height and back
7. `WEBGL_lose_context` lose (1.5 s), then restore (4 s)

### Before the freeze (autoUpdate = true)

| | mobile 393×851 @2.75 | desktop 1440×900 |
|---|---|---|
| frames sampled | 12 163 | 12 243 |
| distinct shadow-input keys | **1** | **1** |
| key changes between consecutive frames | **0** | **0** |
| distinct intensity keys (control) | 8 439 | 7 152 |
| visible castShadow meshes (max) / any castShadow mesh | **0 / 0** | **0 / 0** |
| shadow-casting lights | 3 | 3 |
| scene nodes | 654 (constant) | 654 (constant) |
| effective shadow passes | 11 805 (one per rendered frame) | 11 920 |
| depth draws inside shadow passes | **0** | **0** |

- The key is identical in every segment: all 9 chapter mid shots, ch1-early, ch9-late, both scrolls, the resize and context loss/restore.
- The intensity control changes thousands of times, which confirms the sampling is live and sensitive.
- **0 depth draws** means each pass only clears the maps. They contain nothing but far depth.

The single key:

| Light | World position | Distance | Effective far | mapSize (allocated) | Bias | Spot specifics |
|---|---|---|---|---|---|---|
| PointLight (key) | 0.5, 4.2, 1.2 | 18 | 18 | 2048² cube | −0.0004 | — |
| SpotLight (front) | −0.8, 1.6, 4.2 | 12 | 12 | 1024² | −0.0001 | angle 0.8267, target (0,0,0), not in scene, fov 94.74° |
| PointLight (strip) | 0, 8.68, 0 | 22 | 22 | 1024² cube | −0.0005 | — |

All three lights: shadow-camera near 0.5, `visible` true, layers 1, PCF (`type 1`).

### After the freeze (this change)

| | mobile | desktop |
|---|---|---|
| distinct shadow-input keys | 1 | 1 |
| effective shadow passes, whole run | 5 (detail run), 7 (first run) | 5 |
| passes at load | 2 in the first scene frame (1 reflector, consuming R3F's configure-time flag, as in F; 1 main, from the mount re-arm) | 2 (1 reflector, 1 main) |
| passes during the 11 shots, slow scroll and fast scroll | **0** | **0** |
| passes on resize (2 size changes) | 2 (main) | 2 (main) |
| passes during context loss | 0 | 0 |
| passes after restore | 1 (main, own `webglcontextrestored` re-arm) | 1 (main) |
| `shadowMap.enabled` / type | true / PCF | true / PCF |

The first mobile run showed 2 extra load-time passes inside reflector renders, which means a re-arm was consumed by the next frame's reflector render instead of the main pass. That happens if the composer skips a main pass during startup. The maps are identical either way: same lights, 0 casters, and the hidden floor is not a caster. It also only happens behind the intro overlay.

## 3. Freeze design (as implemented)

- `src/components/3d/ShadowFreeze.tsx` is the last child inside the scene `<Suspense>`.
  - In a layout effect: `gl.shadowMap.autoUpdate = false` and a pending refresh. On unmount: listener removed and `autoUpdate = true` restored.
  - Its priority-0 `useFrame` runs after the reflector's `useFrame` and after the HeroVehicle and Environment updates, and before the composer (priority 1). A re-arm is therefore consumed by the main scene pass, which is exactly where F renders shadow maps.
- `gl.shadowMap.needsUpdate = true` is set when the controller has a pending request or the per-frame signature changed. Pending requests come from:
  - mount (Suspense or asset resolution)
  - the component's own `webglcontextrestored` listener on `gl.domElement`
  - R3F `size` or `viewport.dpr` change
  - `requestShadowRefresh()`
- The signature (`src/components/3d/shadowSignature.ts`) is a reusable `Float64Array`, compared in place, with an iterative traversal on a reused stack. It allocates nothing per frame and skips invisible subtrees, like three does. It covers:
  - shadowMap `enabled`/`type` and camera layers
  - per shadow light: id, kind, layers, matrixWorld, distance, angle, target matrixWorld, mapSize, bias, normalBias, radius, blurSamples, focus, aspect, shadow-camera near, effective far, zoom, and the ortho frustum where present
  - per caster: id, layers, frustumCulled, matrixWorld, geometry id, position/index versions, drawRange, groups, and per material id, version, visible, side, shadowSide and alphaTest; also instancing count/version and morph influences. Skinned or batched casters are treated as changing every frame.
  - visible-node, light and caster counts
- Intensity, color, decay and penumbra are excluded: they do not enter the depth maps.
- World matrices of lights and casters are brought up to date with `updateWorldMatrix(true, false)`, the same computation the next render does. A spot target that is not in the scene is read as is, because three never updates it either.
- No render gate exists yet (tasks 4 and 6 are not implemented), so there are no `gate.invalidate('shadow')` calls. The frameloop is still `always`, so a re-arm is consumed on the next frame.

## Limits

- The signature cannot see in-place edits to geometry data that do not bump an attribute `version`. `requestShadowRefresh()` exists for such future callers.
- With a zero-caster scene, a refresh consumed by the reflector render rather than the main pass is pixel-identical. With future casters, the floor being hidden in that pass would matter only if the floor itself cast shadows.
- No device measurement was taken. The visual gate (33 screenshots) and `ctxloss` image check belong to task 8.2.
