# js-aruco2 (vendored)

ArUco marker detection in plain JavaScript, used to find the scan mat's markers
(`src/mat-detect.ts`).

- Source: [js-aruco2](https://github.com/damianofalcioni/js-aruco2) 2.0.0, files `src/aruco.js`
  and `src/cv.js`, from the npm package.
- License: MIT (`LICENSE.txt`), by Damiano Falcioni and Juan Mellado.
- Changes: turned into ES modules. `cv.js` exports `CV` and `aruco.js` imports it and exports `AR`,
  instead of assigning them to `this` and calling `require`, which the bundler cannot follow.
  Nothing else was changed.

It is kept here, rather than installed from npm, because the package is CommonJS that assigns to
`this`, which the app's bundler does not treat as a module.
