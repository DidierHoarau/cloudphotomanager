<template>
  <nav>
    <ul class="menu-links">
      <li>
        <NuxtLink to="/"><strong>CloudPhotoManager</strong></NuxtLink>
      </li>
    </ul>
    <ul class="menu-links">
      <li
        v-if="syncStore.failuresCount > 0 || syncStore.countTotal > 0"
        class="sync-center-root"
      >
        <button
          type="button"
          class="sync-indicator"
          :class="{
            'sync-indicator-error': syncStore.failuresCount > 0,
            'sync-indicator-blinking': syncStore.countTotal > 0,
          }"
          :title="syncIndicatorTitle"
          :aria-label="syncIndicatorTitle"
          aria-haspopup="dialog"
          :aria-expanded="syncCenterOpen ? 'true' : 'false'"
          @click="toggleSyncCenter"
        >
          <i :class="syncIndicatorIcon"></i>
          <span
            v-if="syncStore.failuresCount > 0"
            class="sync-count-badge"
            aria-hidden="true"
            >{{
              syncStore.failuresCount > 99 ? "99+" : syncStore.failuresCount
            }}</span
          >
        </button>
        <SyncNotificationCenter
          v-if="syncCenterOpen"
          @close="syncCenterOpen = false"
        />
      </li>
      <li v-if="authenticationStore.isAuthenticated">
        <NuxtLink
          to="/gallery"
          aria-label="Gallery"
          title="Gallery"
          :class="baseFolder === 'gallery' ? 'active' : 'inactive'"
          ><i class="bi bi-images" aria-hidden="true"></i
        ></NuxtLink>
      </li>
      <li v-if="authenticationStore.isAuthenticated">
        <NuxtLink
          to="/albums"
          aria-label="Albums"
          title="Albums"
          :class="baseFolder === 'albums' ? 'active' : 'inactive'"
          ><i class="bi bi-collection" aria-hidden="true"></i
        ></NuxtLink>
      </li>
      <li v-if="authenticationStore.isAuthenticated">
        <NuxtLink
          to="/search"
          aria-label="Search"
          title="Search"
          :class="baseFolder === 'search' ? 'active' : 'inactive'"
          ><i class="bi bi-search" aria-hidden="true"></i
        ></NuxtLink>
      </li>
      <li v-if="authenticationStore.isAuthenticated">
        <NuxtLink
          :to="
            authenticationStore.isAdmin
              ? '/settings/accounts'
              : '/settings/profile'
          "
          aria-label="Settings"
          title="Settings"
          :class="baseFolder === 'settings' ? 'active' : 'inactive'"
          ><i class="bi bi-gear-fill" aria-hidden="true"></i
        ></NuxtLink>
      </li>
    </ul>
  </nav>
</template>

<script setup>
import { AuthService } from "~~/services/AuthService";
const authenticationStore = AuthenticationStore();
const syncStore = SyncStore();

const syncCenterOpen = ref(false);
function toggleSyncCenter() {
  syncCenterOpen.value = !syncCenterOpen.value;
}

const syncIndicatorIcon = computed(() =>
  syncStore.countTotal > 0
    ? "bi bi-hourglass-split"
    : "bi bi-exclamation-triangle-fill",
);

const syncIndicatorTitle = computed(() => {
  if (syncStore.failuresCount > 0 && syncStore.countTotal > 0) {
    return "Sync in progress with errors — click to review errors";
  }
  if (syncStore.failuresCount > 0) {
    return "Sync operations failed — click to review";
  }
  return "Sync in progress — click to view the queue";
});
</script>

<script>
import axios from "axios";
import Config from "~~/services/Config.ts";
export default {
  watch: {
    $route(to, from) {
      this.baseFolder = to.fullPath.split("/")[1];
    },
  },
  data() {
    return {
      baseFolder: "",
      sessionRenewTimer: null,
    };
  },
  async created() {
    if (await AuthenticationStore().ensureAuthenticated()) {
      SyncStore().monitor();
      // Renew the session cookie periodically so a tab left open without
      // navigation keeps its session (the server re-issues it from the
      // current valid session); navigation itself also renews server-side.
      this.sessionRenewTimer = setInterval(async () => {
        axios
          .post(
            `${(await Config.get()).SERVER_URL}/users/session`,
            {},
            await AuthService.getAuthHeader(),
          )
          .catch(() => {
            // best effort: an expired session is handled on the next request
          });
      }, 24 * 60 * 60 * 1000);
    }
    this.baseFolder = this.$route.fullPath.split("/")[1];
  },
  beforeUnmount() {
    if (this.sessionRenewTimer) {
      clearInterval(this.sessionRenewTimer);
      this.sessionRenewTimer = null;
    }
  },
};
</script>

<style scoped>
nav {
  min-height: 2rem;
  height: auto;
  flex-wrap: wrap;
  row-gap: var(--space-xs);
  column-gap: var(--space-sm);
}
.menu-links {
  flex-wrap: wrap;
  row-gap: var(--space-xs);
  column-gap: var(--space-sm);
  min-width: 0;
}
.menu-links li {
  padding-right: var(--space-base);
  font-size: var(--font-xl);
}
@media (max-width: 37.5em) {
  .menu-links {
    column-gap: var(--space-md);
  }
  .menu-links li {
    font-size: var(--font-lg);
    padding-right: var(--space-sm);
  }
  nav ul:last-of-type {
    margin-left: auto;
  }
}
.inactive {
  opacity: 0.4;
}
.sync-center-root {
  position: relative;
}
button.sync-indicator {
  position: relative;
  background: none;
  border: none;
  margin: calc(var(--space-sm) * -1);
  padding: var(--space-sm);
  border-radius: var(--radius-md);
  cursor: pointer;
  color: var(--color-primary);
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
button.sync-indicator:hover {
  background: var(--color-bg-hover);
}
button.sync-indicator:focus-visible {
  outline: 2px solid var(--color-primary);
  outline-offset: 1px;
}
.sync-count-badge {
  position: absolute;
  top: -0.35em;
  right: -0.35em;
  min-width: 1.7em;
  height: 1.7em;
  padding: 0 0.35em;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 0.5em;
  font-weight: 600;
  line-height: 1;
  background: var(--color-danger);
  color: var(--color-text-inverse);
  border: 2px solid var(--color-bg);
  border-radius: var(--radius-full);
  pointer-events: none;
}
.sync-indicator-error {
  color: var(--color-danger);
}
.sync-indicator-blinking {
  animation: pulse 1.5s infinite;
}
@keyframes pulse {
  0%,
  100% {
    opacity: 0.55;
  }
  50% {
    opacity: 1;
  }
}
</style>
