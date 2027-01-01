<template>
  <div class="shares-layout page">
    <TabNavigation :tabs="settingsTabs" />
    <div class="shares-header">
      <h4><i class="bi bi-link-45deg"></i> Public Share Links</h4>
      <p class="shares-hint">
        <small>
          Every active folder, album and single-file link. Revoking a link
          cuts access immediately; legacy links can be rotated to get a
          copyable URL.
        </small>
      </p>
    </div>
    <div v-if="!isAdmin" class="shares-state">
      <i class="bi bi-shield-lock"></i>
      <p>Only administrators can manage public share links.</p>
    </div>
    <template v-else>
      <div class="shares-filters">
        <label>
          Account
          <select v-model="accountFilter">
            <option value="">All accounts</option>
            <option
              v-for="account in accounts"
              :key="account.id"
              :value="account.id"
            >
              {{ account.name }}
            </option>
          </select>
        </label>
        <label>
          Type
          <select v-model="scopeFilter">
            <option value="">All types</option>
            <option value="folder">Folders</option>
            <option value="album">Albums</option>
            <option value="file">Files</option>
          </select>
        </label>
        <button
          class="secondary outline shares-refresh"
          :disabled="loading"
          aria-label="Refresh share links"
          @click="refreshShares"
        >
          <i class="bi bi-arrow-clockwise"></i> Refresh
        </button>
      </div>
      <ShareLinksPanel
        ref="shareLinksPanel"
        mode="global"
        :account-id="accountFilter"
        :scope="scopeFilter"
        :accounts="accounts"
        :is-admin="isAdmin"
      />
    </template>
  </div>
</template>

<script>
import { getSettingsTabs } from "~~/utils/SettingsTabs";

export default {
  data() {
    return {
      settingsTabs: getSettingsTabs(),
      loading: false,
      accountFilter: "",
      scopeFilter: "",
    };
  },
  computed: {
    isAdmin() {
      return AuthenticationStore().isAdmin;
    },
    accounts() {
      return AccountsStore().accounts;
    },
  },
  async created() {
    await AuthenticationStore().ensureAuthenticated();
    if (!this.isAdmin) {
      this.$router.replace({ path: "/settings/profile" });
      return;
    }
    await AccountsStore().fetch();
  },
  methods: {
    async refreshShares() {
      this.loading = true;
      try {
        await this.$refs.shareLinksPanel?.loadShares();
      } finally {
        this.loading = false;
      }
    },
  },
};
</script>

<style scoped>
.shares-layout {
  display: flex;
  flex-direction: column;
  gap: var(--space-base);
}
.shares-header h4 {
  margin: 0;
}
.shares-hint {
  margin: var(--space-xs) 0 0 0;
}
.shares-filters {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--space-sm);
}
.shares-filters label {
  display: flex;
  flex-direction: column;
  gap: var(--space-xs);
}
.shares-filters select {
  width: auto;
  margin: 0;
}
.shares-refresh {
  width: auto;
  margin: 0;
}
.shares-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-md);
  padding: var(--space-3xl) var(--space-base);
  opacity: 0.7;
  text-align: center;
}
.shares-state i {
  font-size: var(--icon-size-lg);
}
</style>
