<template>
  <div class="page">
    <TabNavigation :tabs="settingsTabs" />
    <div class="user-page">
      <div class="profile-content">
        <!-- Account Info -->
        <article>
          <h3>
            <i class="bi bi-person-circle"></i>
            Account
          </h3>
          <p>
            Logged in as
            <strong>{{ authenticationStore.userInfo.userName }}</strong>
            <span v-if="authenticationStore.isAdmin" class="badge badge-admin"
              >Admin</span
            >
            <span v-else class="badge badge-user">User</span>
          </p>
          <div class="article-actions">
            <button class="secondary outline" @click="logout()">
              <i class="bi bi-box-arrow-right"></i> Logout
            </button>
          </div>
        </article>

        <!-- Approve a cross-device sign-in -->
        <article v-if="loginCodeAvailable">
          <AuthorizeDeviceCard
            :service="loginCodeService"
            variant="plain"
            :heading-level="3"
            @approved="onLoginCodeApproved"
          />
        </article>

        <!-- Change Password -->
        <article>
          <h3>
            <i class="bi bi-key"></i>
            Change Password
          </h3>
          <p>Update your account password.</p>
          <div v-if="!isChangePasswordStarted">
            <button @click="changePasswordStart(true)">
              <i class="bi bi-pencil"></i> Change Password
            </button>
          </div>
          <div v-else>
            <label>
              Current Password
              <input
                type="password"
                v-model="user.passwordOld"
                placeholder="Enter current password"
              />
            </label>
            <label>
              New Password
              <input
                type="password"
                v-model="user.password"
                placeholder="Enter new password"
                @keyup.enter="changePassword()"
              />
            </label>
            <div class="article-actions">
              <button class="secondary" @click="changePasswordStart(false)">
                Cancel
              </button>
              <button :disabled="savingPassword" @click="changePassword()">
                <i class="bi bi-check-lg"></i>
                {{ savingPassword ? "Saving…" : "Save" }}
              </button>
            </div>
          </div>
        </article>

        <!-- Theme Preference -->
        <article>
          <h3>
            <i class="bi bi-palette"></i>
            Theme
          </h3>
          <p>Switch between dark and light mode.</p>
          <div class="article-actions">
            <button class="secondary outline" @click="toggleTheme">
              <i :class="isDark ? 'bi bi-sun-fill' : 'bi bi-moon-fill'"></i>
              {{ isDark ? "Switch to Light Mode" : "Switch to Dark Mode" }}
            </button>
          </div>
        </article>
        <!-- Memories Preference -->
        <article>
          <h3>
            <i class="bi bi-calendar-heart"></i>
            Memories
          </h3>
          <p>
            Show the Memories tab with On this day, the past 7 days and monthly
            highlights.
          </p>
          <div class="article-actions">
            <label class="article-checkbox">
              <input
                type="checkbox"
                v-model="memoriesEnabled"
                @change="toggleMemories()"
              />
              Enable Memories
            </label>
          </div>
        </article>
      </div>
    </div>
  </div>
</template>

<script setup>
const authenticationStore = AuthenticationStore();
</script>

<script>
import axios from "axios";
import Config from "~~/services/Config.ts";
import { AuthService } from "~~/services/AuthService";
import { UserService } from "~~/services/UserService";
import { handleError, EventBus, EventTypes } from "~~/services/EventBus";
import { ThemeService } from "~~/services/ThemeService";
import { PreferencesMemories } from "~~/services/PreferencesMemories";
import { getSettingsTabs } from "~~/utils/SettingsTabs";
import { clearClientData } from "~~/services/ClientDataCleanup";
import AuthorizeDeviceCard from "@devopsplaybook.io/common-web/components/AuthorizeDeviceCard.vue";
import {
  loginCodesServiceCreate,
  loginCodesIsAvailable,
} from "~~/utils/loginCodes";

export default {
  components: {
    AuthorizeDeviceCard,
  },
  data() {
    return {
      settingsTabs: getSettingsTabs(),
      user: {},
      isChangePasswordStarted: false,
      savingPassword: false,
      isDark: false,
      memoriesEnabled: true,
      loginCodeService: loginCodesServiceCreate(),
      loginCodeAvailable: false,
    };
  },
  async created() {
    this.isDark = ThemeService.isDark();
    this.memoriesEnabled = PreferencesMemories.isEnabled();
    if (!(await UserService.isInitialized())) {
      useRouter().push({ path: "/users/new" });
    }
    if (!(await AuthService.isAuthenticated())) {
      useRouter().push({ path: "/users/login" });
    }
    // Hidden entirely when the feature is off: the routes answer 404.
    this.loginCodeAvailable = await loginCodesIsAvailable(
      this.loginCodeService,
    );
  },
  methods: {
    onLoginCodeApproved() {
      EventBus.emit(EventTypes.ALERT_MESSAGE, {
        type: "info",
        text: "Device approved",
      });
    },
    toggleTheme() {
      this.isDark = ThemeService.toggleTheme();
    },
    toggleMemories() {
      PreferencesMemories.setEnabled(this.memoriesEnabled);
    },
    async changePassword() {
      if (this.user.password && this.user.passwordOld) {
        this.savingPassword = true;
        try {
          await axios.put(
            `${(await Config.get()).SERVER_URL}/users/password`,
            this.user,
            await AuthService.getAuthHeader(),
          );
          EventBus.emit(EventTypes.ALERT_MESSAGE, {
            type: "info",
            text: "Password Changed",
          });
          this.isChangePasswordStarted = false;
          this.user = {};
        } catch (err) {
          handleError(err);
        } finally {
          this.savingPassword = false;
        }
      } else {
        EventBus.emit(EventTypes.ALERT_MESSAGE, {
          type: "error",
          text: "Password missing",
        });
      }
    },
    async logout() {
      // Wipe IndexedDB, service-worker data caches and markers before the
      // session ends, so the next user on a shared browser sees nothing.
      await clearClientData();
      await AuthService.logout();
      AuthenticationStore().isAuthenticated = false;
      AuthenticationStore().userInfo = {};
      // Full reload so all in-memory Pinia state is discarded too.
      window.location.assign("/users/login");
    },
    changePasswordStart(enable) {
      this.isChangePasswordStarted = enable;
      this.user = {};
    },
  },
};
</script>

<style scoped>
.user-page {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding-top: var(--space-base);
  width: 100%;
}

.profile-content {
  width: 100%;
  max-width: var(--content-max-width);
  display: flex;
  flex-direction: column;
  gap: var(--space-base);
}

.badge {
  display: inline-block;
  font-size: var(--font-sm);
  padding: var(--badge-padding);
  border-radius: var(--radius-sm);
  margin-left: var(--space-sm);
  vertical-align: middle;
  font-weight: 600;
}

.badge-admin {
  color: var(--color-danger);
  background: var(--color-danger-bg);
}

.badge-user {
  color: var(--color-primary);
  background: var(--color-primary-focus-ring);
}

.article-actions {
  margin-top: var(--space-base);
  display: flex;
  gap: var(--space-sm);
}

.article-checkbox {
  display: inline-flex;
  align-items: center;
  gap: var(--space-sm);
  cursor: pointer;
}

.article-checkbox input[type="checkbox"] {
  cursor: pointer;
  accent-color: var(--color-primary);
}
</style>
