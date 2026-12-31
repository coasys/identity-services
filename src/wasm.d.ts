/** A WebAssembly module imported by wrangler and the test pool: `import wasm from 'pkg/x_bg.wasm'`. */
declare module '*.wasm' {
  const module: WebAssembly.Module;
  export default module;
}
