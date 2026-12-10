// 由 vite SSR 图加载(test/helpers/render.ts 用 ssrLoadModule 取它):组件和渲染器必须用**同一份** react。
// Windows 上 vite 解析裸依赖用自家 URL,盘符大小写可能和 node 解析的不一样(file:///C:/… vs file:///c:/…),
// node 会因此装出两份 react —— 渲染器在一个上设 hook dispatcher、组件在另一个上读 useState,直接 invalid-hook-call。
// 渲染器也走同一张图,两边同源,大小写怎么变都拆不开。
import * as React from "react";
import * as ReactDOMServer from "react-dom/server";

export { React, ReactDOMServer };