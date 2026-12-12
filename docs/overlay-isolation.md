# 页面浮层样式隔离

浮层挂在 `#brew-finder-overlay-host` 的 Shadow DOM 中，内部保留 `#brew-finder-overlay`。宿主插入 `document.documentElement`，避开 `body` 的变换与裁剪。网页的 `section`、`button`、`code`、通配符和同名 class 选择器不会命中浮层内部，浮层样式也不会应用到网页。

Shadow DOM 仍允许字体等可继承属性传入，因此内部容器使用 `all: initial` 后定义自己的字体、颜色和布局；语言方向由 `dir` 属性设置。宿主使用 `:host { all: initial !important; display: contents !important; }`，避免网页直接修改宿主的显示、变换等属性。这里的隔离针对 CSS，并不是防止网页脚本操作 DOM 的安全边界。

`overlay.css` 不再通过 manifest 注入网页。内容脚本仅在需要展示浮层时读取扩展包内的 CSS，创建 `CSSStyleSheet` 并挂到 `shadowRoot.adoptedStyleSheets`，成功后再将宿主插入页面。CSS 作为 `web_accessible_resources` 明确声明；不请求外部服务器，也不增加权限。关闭浮层时移除整个宿主。

## 浏览器回归

```bash
npm ci
npx playwright install chromium
npm run test:browser
```

测试在独立 Chromium 配置中加载真实 MV3 扩展，使用临时映射数据和本机网页，无需生成 Homebrew 数据。覆盖全局样式、同名 class、`!important`、继承属性、`body` 变换与裁剪、严格 CSP、复制命令、关闭记忆、移动端、深色和 RTL 布局。网页自身的样式也必须保持有效。测试生成 `.build/overlay-isolation.png` 和完整页面截图，退出后清理临时扩展和浏览器配置。

测试还比较竖排文档中的布局数值；当前 Chromium 对竖排文档的截图会偏移普通固定元素，因此截图取自横排冲突页。Shadow DOM 提供 CSS 作用域隔离，不保证改变文档根节点或浏览器视口的渲染行为。

普通单元测试仍通过 `npm test` 运行，不需要浏览器。数据发布工作流同时运行两套测试。
