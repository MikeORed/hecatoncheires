import AppLayout from '@cloudscape-design/components/app-layout';
import Box from '@cloudscape-design/components/box';
import SideNavigation from '@cloudscape-design/components/side-navigation';
import TopNavigation from '@cloudscape-design/components/top-navigation';
import { Route, Routes, useLocation, useNavigate } from 'react-router';

import { useSession } from '../state/auth.js';
import { ConfigView } from './config-view.js';
import { FleetView } from './fleet-view.js';
import { InvocationView } from './invocation-view.js';
import { RouterLink } from './router-link.js';

function NotFound() {
  return (
    <Box padding="l">
      <p>This page does not exist.</p>
      <RouterLink href="/">Back to the fleet</RouterLink>
    </Box>
  );
}

/** The side navigation entry a path belongs to: a Config_View sits under the Fleet. */
export function activeNavHref(pathname: string): string {
  if (pathname.startsWith('/configs/')) return '/';
  return pathname;
}

/** The signed-in shell: top bar, side navigation and the routes. */
export function App({ stage }: { stage: string }) {
  const session = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  return (
    <>
      <div id="top-nav">
        <TopNavigation
          identity={{
            href: '/',
            title: `Hecatoncheires (${stage})`,
            onFollow: (event) => {
              event.preventDefault();
              void navigate('/');
            },
          }}
          utilities={[
            {
              type: 'button',
              text: 'Sign out',
              onClick: () => void session.signOut(),
            },
          ]}
        />
      </div>
      <AppLayout
        toolsHide
        navigation={
          <SideNavigation
            activeHref={activeNavHref(location.pathname)}
            items={[
              { type: 'link', text: 'Fleet', href: '/' },
              { type: 'link', text: 'Invocations', href: '/invocations' },
            ]}
            onFollow={(event) => {
              event.preventDefault();
              void navigate(event.detail.href);
            }}
          />
        }
        content={
          <Routes>
            <Route path="/" element={<FleetView />} />
            <Route path="/configs/:configName" element={<ConfigView />} />
            <Route path="/invocations" element={<InvocationView />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        }
      />
    </>
  );
}
