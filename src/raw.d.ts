// Tests read a source file as text (`import src from './x.ts?raw'`).
declare module '*?raw' {
  const source: string;
  export default source;
}
