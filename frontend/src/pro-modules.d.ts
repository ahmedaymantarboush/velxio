// The optional pro overlay (`@pro/*`) is resolved by the Vite alias at build
// time (a no-op stub by default). Declare the specifiers so type-checking does
// not need the overlay's sources.
declare module '@pro/*';
