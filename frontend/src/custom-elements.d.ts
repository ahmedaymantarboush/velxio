// Custom elements (wokwi-*, velxio-*) used as JSX tags. React 19 reads the
// JSX namespace from the 'react' module, so the legacy global declarations
// in vite-env.d.ts and the component files do not apply to it.
import 'react';

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      [tag: `wokwi-${string}`]: any;
      [tag: `velxio-${string}`]: any;
    }
  }
}
