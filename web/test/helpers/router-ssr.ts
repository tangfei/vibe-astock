// 路由原语的 SSR 转出口:渲染器里的组件用哪份 react-router,测试就得用哪份。
// render.ts 的 vite SSR 配置把 react-router noExternal 了;测试文件直接 import
// react-router-dom 会拿到 node 解析的另一份实例,context 接不上(Link 报「不在路由里」、
// useNavigation 报「不在 data router 里」)。经 r.load("/test/helpers/router-ssr.ts")
// 拿到的原语和组件同一张图。Layout 用 useNavigation,得是 data router:
// createMemoryRouter + RouterProvider,和线上 createBrowserRouter 同一族。
export { createMemoryRouter, RouterProvider } from "react-router-dom";