import { Switch, Route, Router as WouterRouter } from "wouter";
import { MutationCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setAuthSessionTypeGetter } from "@workspace/auth-web";
import { setSessionTypeGetter } from "@workspace/api-client-react";
import { getSessionType } from "@/lib/session-type";
import Landing from "@/pages/Landing";
import StudentWorkspace from "@/pages/StudentWorkspace";
import AdminDashboard from "@/pages/AdminDashboard";
import AdminWorkspaceView from "@/pages/AdminWorkspaceView";
import TeacherDemoWorkspace from "@/pages/TeacherDemoWorkspace";
import CheatSheetView from "@/pages/CheatSheetView";
import NotFound from "@/pages/not-found";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { toast } from "@/hooks/use-toast";
import { t } from "@/lib/i18n";

// Wire up session type getter for all subsystems (auth, API client, WebSocket)
setAuthSessionTypeGetter(getSessionType);
setSessionTypeGetter(getSessionType);

const queryClient = new QueryClient({
  // No action fails silently. A place with a better message of its own replaces this one.
  mutationCache: new MutationCache({
    onError: () => { toast({ title: t('ui.action_failed'), description: t('ui.action_failed_desc'), variant: 'destructive' }); },
  }),
});

function Router() {
  return (
    <Switch>
      <Route path="/" component={Landing} />
      <Route path="/workspace"><StudentWorkspace /></Route>
      <Route path="/admin" component={AdminDashboard} />
      <Route path="/admin/student/:id" component={AdminWorkspaceView} />
      <Route path="/admin/demo-workspace" component={TeacherDemoWorkspace} />
      <Route path="/cheatsheet/:id" component={CheatSheetView} />
      <Route component={NotFound} />
    </Switch>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
          <ErrorBoundary><Router /></ErrorBoundary>
        </WouterRouter>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
