/** Vite 的 ?raw 匯入：測試拿原始碼文字比對（例如 test/landing.test.ts 比對首屏標記） */
declare module "*?raw" {
  const source: string;
  export default source;
}
