import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { OrbApp } from "./OrbApp";
import { backend } from "../services/backend";
import { useTaskStore } from "../stores/taskStore";

// Exercise the actual DOM, store and browser persistence. Native GPU output
// is verified separately by the Windows evidence workflow.
vi.mock("../components/orb/BlackHoleCanvas", () => ({ BlackHoleCanvas: () => null }));

async function add(title: string) {
  fireEvent.click(screen.getByRole("button", { name: "在 Q1 新增任务" }));
  const input = screen.getByLabelText("重要且紧急新增任务");
  fireEvent.change(input, { target: { value: title } });
  fireEvent.submit(input.closest("form")!);
  await screen.findByText(title);
}

beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  useTaskStore.setState({ tasks: [], relations: [], error: null });
  render(<OrbApp/>);
  await waitFor(() => expect(useTaskStore.getState().loading).toBe(false));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("single-window task workflow", () => {
  it("persists edits, searches notes, completes, restores and deletes in place", async () => {
    await add("核对日志");
    fireEvent.click(screen.getByText("核对日志"));
    fireEvent.change(screen.getByLabelText("任务描述"), { target: { value: "本周交付" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await screen.findByText("核对日志");
    const search = screen.getByLabelText("搜索任务");
    fireEvent.change(search, { target: { value: "下周" } });
    expect(screen.queryByText("核对日志")).toBeNull();
    fireEvent.change(search, { target: { value: "本周" } });
    fireEvent.click(screen.getByLabelText("完成 核对日志"));
    await screen.findByLabelText("恢复 核对日志");
    fireEvent.click(screen.getByRole("button", { name: "未完成" }));
    expect(screen.queryByText("核对日志")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "已完成" }));
    fireEvent.click(screen.getByLabelText("恢复 核对日志"));
    await waitFor(() => expect(screen.queryByText("核对日志")).toBeNull());
    expect((await backend.listTasks())[0]).toMatchObject({ status: "todo", completedAt: null, progress: 0 });
    fireEvent.click(screen.getByRole("button", { name: "全部" }));
    fireEvent.click(screen.getByRole("button", { name: "收起任务空间" }));
    fireEvent.click(screen.getByLabelText("展开黑洞四象限任务空间"));
    fireEvent.click(screen.getByText("核对日志"));
    expect(screen.getByLabelText("任务描述")).toHaveValue("本周交付");
    vi.spyOn(window, "confirm").mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    await waitFor(async () => expect(await backend.listTasks()).toHaveLength(0));
  });

  it("persists, searches and removes tags after reloading saved tasks", async () => {
    await add("发布版本");
    fireEvent.click(screen.getByText("发布版本"));
    fireEvent.change(screen.getByLabelText("任务标签"), { target: { value: "构建，PR,pr" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await screen.findByText("发布版本");
    cleanup();
    useTaskStore.setState({ tasks: [], relations: [] });
    render(<OrbApp/>);
    const search = screen.getByLabelText("搜索任务");
    fireEvent.change(search, { target: { value: "构建" } });
    await screen.findByText("发布版本");
    expect((await backend.listTasks())[0].tags).toHaveLength(2);
    fireEvent.click(screen.getByText("发布版本"));
    fireEvent.click(screen.getByRole("button", { name: "移除标签 构建" }));
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.queryByLabelText("任务标签")).toBeNull());
    expect(screen.queryByText("发布版本")).toBeNull();
    fireEvent.change(search, { target: { value: "pr" } });
    expect(screen.getByText("发布版本")).toBeInTheDocument();
    expect((await backend.listTasks())[0].tags.map((tag) => tag.name)).toEqual(["PR"]);
  });

  it("shows structured native errors and retries without dropping the draft", async () => {
    await add("底稿");
    fireEvent.click(screen.getByText("底稿"));
    const input = screen.getByLabelText("任务标题");
    fireEvent.change(input, { target: { value: "修订" } });
    vi.spyOn(backend, "updateTask").mockRejectedValueOnce({ code: "DATABASE", message: "数据库正忙" });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("数据库正忙");
    expect(input).toHaveValue("修订");
    expect((await backend.listTasks())[0].title).toBe("底稿");
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await screen.findByText("修订");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("cancels interrupted drags and uses the actual release quadrant", async () => {
    await add("移动测试");
    const card = screen.getByText("移动测试").closest("article")!;
    const q2 = document.querySelector('[data-quadrant="q2"]')!;
    const q4 = document.querySelector('[data-quadrant="q4"]')!;
    const hit = vi.fn(() => q2);
    const original = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: hit });
    // jsdom does not implement layout or native pointer capture.
    Object.assign(card, { hasPointerCapture: () => false });
    const pointer = (type: string, clientX: number) => {
      const event = new MouseEvent(type, { bubbles: true, button: 0, clientX, clientY: 100 });
      Object.defineProperty(event, "pointerId", { value: 5 });
      fireEvent(card, event);
    };
    try {
      pointer("pointerdown", 40);
      pointer("pointermove", 710);
      expect(screen.getByTestId("task-drag-preview")).toBeInTheDocument();
      pointer("pointercancel", 710);
      expect(screen.queryByTestId("task-drag-preview")).toBeNull();
      expect((await backend.listTasks())[0].quadrant).toBe("q1");
      pointer("pointerdown", 40);
      pointer("pointermove", 710);
      hit.mockReturnValue(q4);
      pointer("pointerup", 720);
      await waitFor(() => expect(q4).toHaveTextContent("移动测试"));
      expect((await backend.listTasks())[0]).toMatchObject({ quadrant: "q4", important: false, urgent: false });
    } finally {
      if (original) Object.defineProperty(document, "elementFromPoint", original);
      else Reflect.deleteProperty(document, "elementFromPoint");
    }
  });

  it("keeps a draft while collapsed and discards it only on explicit cancellation", async () => {
    fireEvent.click(screen.getByRole("button", { name: "在 Q1 新增任务" }));
    const label = "重要且紧急新增任务";
    fireEvent.change(screen.getByLabelText(label), { target: { value: "明日提醒" } });
    fireEvent.click(screen.getByLabelText("收起任务空间"));
    fireEvent.click(screen.getByLabelText("展开黑洞四象限任务空间"));
    expect(screen.getByLabelText(label)).toHaveValue("明日提醒");
    fireEvent.keyDown(screen.getByLabelText(label), { key: "Escape" });
    expect(screen.queryByLabelText(label)).toBeNull();
    expect(await backend.listTasks()).toEqual([]);
  });

  it("keeps failed submissions available to retry and cancels edits without writing", async () => {
    vi.spyOn(backend, "createTask").mockRejectedValueOnce(new Error("磁盘已满"));
    fireEvent.click(screen.getByRole("button", { name: "在 Q1 新增任务" }));
    const input = screen.getByLabelText("重要且紧急新增任务");
    fireEvent.change(input, { target: { value: "保留输入" } });
    fireEvent.submit(input.closest("form")!);
    expect(await screen.findByRole("alert")).toHaveTextContent("磁盘已满");
    expect(input).toHaveValue("保留输入");
    fireEvent.submit(input.closest("form")!);
    fireEvent.click(await screen.findByText("保留输入"));
    const title = screen.getByLabelText("任务标题");
    fireEvent.change(title, { target: { value: "临时标题" } });
    fireEvent.blur(title);
    fireEvent.keyDown(title, { key: "Escape" });
    expect((await backend.listTasks())[0].title).toBe("保留输入");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
