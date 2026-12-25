import { createRoot } from "react-dom/client";
import "./style.css";

function App() {
  return (
    <main>
      <img src="/mark.svg" width="76" height="76" alt="" />
      <h1>CardLens · 牌镜</h1>
      <p>开发预览 · 尚未启用屏幕捕获与记牌</p>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
