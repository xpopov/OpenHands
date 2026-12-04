import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NewProjectModal } from "#/components/features/projects/new-project-modal";
import ProjectsService, {
  type Project,
} from "#/api/projects-service/projects-service.api";
import SettingsService from "#/api/settings-service/settings-service.api";
import { DEFAULT_SETTINGS } from "#/services/settings";
import { http, HttpResponse } from "msw";
import { server } from "#/mocks/node";
import { clearCachedAgentServerInfo } from "#/api/agent-server-compatibility";
import {
  setRegisteredBackends,
  setActiveSelection,
} from "#/api/backend-registry/active-store";

const { agentProfiles } = vi.hoisted(() => ({
  agentProfiles: { profiles: [] as object[] },
}));
vi.mock("#/hooks/query/use-agent-profiles", () => ({
  useAgentProfiles: () => ({ data: agentProfiles }),
}));
vi.mock("#/hooks/query/use-local-workspaces", () => ({
  useLocalWorkspaces: () => ({
    data: { workspaces: [{ path: "/work/new", name: "New" }] },
  }),
}));
vi.mock("#/contexts/active-backend-context", () => ({
  useActiveBackend: () => ({ backend: null }),
}));

let dockerOnly = false;

const PROJECT = { id: "aa", name: "Tools" } as Project;

function withConversationSettings(conversationSettings: object) {
  vi.spyOn(SettingsService, "getSettings").mockResolvedValue({
    ...DEFAULT_SETTINGS,
    conversation_settings: conversationSettings,
  } as Awaited<ReturnType<typeof SettingsService.getSettings>>);
}

async function createProject(workspace = "/work/new") {
  const create = vi
    .spyOn(ProjectsService, "createProject")
    .mockResolvedValue(PROJECT);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <NewProjectModal onClose={vi.fn()} onCreated={vi.fn()} />
    </QueryClientProvider>,
  );
  await userEvent.type(screen.getByTestId("new-project-name"), "Tools");
  await userEvent.selectOptions(
    screen.getByTestId("new-project-workspace"),
    workspace,
  );
  await userEvent.click(screen.getByTestId("new-project-create"));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  return create.mock.calls[0][0].coordinator;
}

describe("NewProjectModal", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    agentProfiles.profiles = [];
    dockerOnly = false;
    clearCachedAgentServerInfo();
    setRegisteredBackends([
      {
        id: "projects",
        name: "Projects",
        kind: "local",
        host: "http://localhost:9876",
        apiKey: "test",
      },
    ]);
    setActiveSelection({ backendId: "projects" });
    server.use(
      http.get("*/server_info", () =>
        HttpResponse.json({
          version: "1.66.0",
          conversation_runtime: dockerOnly ? "docker" : "local",
        }),
      ),
    );
  });

  it("offers no ACP profile for the workers, since the server refuses one", () => {
    agentProfiles.profiles = [
      { id: "p1", name: "Builder", agent_kind: "openhands" },
      { id: "p2", name: "Claude Code", agent_kind: "acp" },
    ];
    render(
      <QueryClientProvider client={new QueryClient()}>
        <NewProjectModal onClose={vi.fn()} onCreated={vi.fn()} />
      </QueryClientProvider>,
    );
    const options = Array.from(
      screen
        .getByTestId("new-project-worker-profile")
        .querySelectorAll("option"),
    ).map((option) => option.textContent);
    expect(options).toContain("Builder");
    expect(options).not.toContain("Claude Code");
  });

  it("starts the coordinator with the user's approval settings", async () => {
    withConversationSettings({
      confirmation_mode: true,
      security_analyzer: null,
      max_iterations: 80,
    });

    expect(await createProject()).toEqual({
      working_dir: "/work/new",
      title: "Tools",
      confirmation_policy: { kind: "AlwaysConfirm" },
      max_iterations: 80,
    });
  });

  it("passes the risk analyzer along when the user picked it", async () => {
    withConversationSettings({
      confirmation_mode: true,
      security_analyzer: "llm",
    });

    expect(await createProject()).toMatchObject({
      confirmation_policy: { kind: "ConfirmRisky" },
      security_analyzer: { kind: "LLMSecurityAnalyzer" },
    });
  });

  it("keeps a picked host folder for a Docker Project coordinator", async () => {
    dockerOnly = true;
    withConversationSettings({ confirmation_mode: false });

    expect(await createProject()).toMatchObject({ working_dir: "/work/new" });
  });

  it("uses an isolated workspace for a Docker Project without a folder", async () => {
    dockerOnly = true;
    withConversationSettings({ confirmation_mode: false });

    expect(await createProject("")).toMatchObject({
      working_dir: "/workspace",
    });
  });

  it("never asks when the user turned approval off", async () => {
    withConversationSettings({ confirmation_mode: false });

    expect(await createProject()).toMatchObject({
      confirmation_policy: { kind: "NeverConfirm" },
    });
  });
});
