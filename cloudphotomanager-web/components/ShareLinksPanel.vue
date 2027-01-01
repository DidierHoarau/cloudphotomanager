<template>
  <div class="share-links-panel">
    <div v-if="!isAdmin" class="share-state">
      <i class="bi bi-shield-lock"></i>
      <p>Only administrators can manage share links.</p>
    </div>
    <template v-else-if="mode === 'global'">
      <Loading v-if="loading" />
      <div v-else-if="shares.length === 0" class="share-state">
        <i class="bi bi-link-slash"></i>
        <p>No active share links.</p>
      </div>
      <ul v-else class="shares-list">
        <li v-for="share in shares" :key="share.id" class="share-row">
          <div class="share-row-main">
            <span class="share-scope" :class="`share-scope-${share.scope}`">
              <i :class="scopeIcon(share.scope)" aria-hidden="true"></i>
              {{ share.scope }}
            </span>
            <strong class="share-target">{{
              share.targetName || "Unavailable target"
            }}</strong>
            <small class="share-account">{{
              accountName(share.accountId)
            }}</small>
          </div>
          <dl class="share-details">
            <div>
              <dt>Owner</dt>
              <dd>{{ share.ownerName || "Unknown" }}</dd>
            </div>
            <div>
              <dt>Created</dt>
              <dd>{{ formatDate(share.dateCreated) }}</dd>
            </div>
            <div>
              <dt>Expires</dt>
              <dd>
                {{
                  share.dateExpires ? formatDate(share.dateExpires) : "Never"
                }}
              </dd>
            </div>
            <div>
              <dt>Last access</dt>
              <dd>
                {{
                  share.lastAccessDate
                    ? formatDate(share.lastAccessDate)
                    : "Never"
                }}
              </dd>
            </div>
          </dl>
          <div class="share-row-actions">
            <button
              v-if="share.sharePath"
              class="secondary outline share-action"
              :aria-label="`Copy link for ${share.targetName || share.scope}`"
              @click="copyShare(share)"
            >
              <i class="bi bi-clipboard"></i> Copy link
            </button>
            <button
              v-else
              class="secondary outline share-action"
              :disabled="rotatingShareId === share.id"
              :aria-label="`Rotate legacy link for ${share.targetName || share.scope}`"
              @click="rotateShare(share)"
            >
              <i class="bi bi-arrow-repeat"></i>
              {{ rotatingShareId === share.id ? "Rotating..." : "Rotate" }}
            </button>
            <button
              class="secondary outline share-action share-revoke"
              :disabled="revokingShareId === share.id"
              :aria-label="`Revoke link for ${share.targetName || share.scope}`"
              @click="revokeShare(share)"
            >
              <i class="bi bi-trash"></i>
              {{ revokingShareId === share.id ? "Revoking..." : "Revoke" }}
            </button>
          </div>
          <p v-if="share.legacy" class="share-legacy">
            <small>
              <i class="bi bi-exclamation-triangle"></i>
              Legacy link created before links were re-copyable. Rotate it to
              get a new URL; the old one stops working.
            </small>
          </p>
        </li>
      </ul>
    </template>
    <template v-else>
      <Loading v-if="loading" />
      <template v-else>
        <ul v-if="shares.length > 0" class="share-list">
          <li v-for="share in shares" :key="share.id" class="share-item">
            <div class="share-item-info">
              <small>
                Created {{ formatDate(share.dateCreated) }} &middot;
                <template v-if="share.dateExpires">
                  expires {{ formatDate(share.dateExpires) }}
                </template>
                <template v-else> never expires </template>
                <template v-if="share.lastAccessDate">
                  &middot; last opened {{ formatDate(share.lastAccessDate) }}
                </template>
              </small>
              <small v-if="share.legacy" class="share-legacy">
                Legacy link: rotate it to copy a new URL (the old one stops
                working).
              </small>
            </div>
            <div class="share-item-actions">
              <button
                v-if="share.sharePath"
                class="secondary outline share-item-btn"
                :aria-label="`Copy link for ${scopeLabel}`"
                @click="copyShare(share)"
              >
                <i class="bi bi-clipboard"></i> Copy
              </button>
              <button
                v-else
                class="secondary outline share-item-btn"
                :disabled="rotatingShareId === share.id"
                :aria-label="`Rotate link for ${scopeLabel}`"
                @click="rotateShare(share)"
              >
                <i class="bi bi-arrow-repeat"></i>
                {{ rotatingShareId === share.id ? "Rotating..." : "Rotate" }}
              </button>
              <button
                class="secondary outline share-item-btn"
                :disabled="revokingShareId === share.id"
                :aria-label="`Revoke link for ${scopeLabel}`"
                @click="revokeShare(share)"
              >
                <i class="bi bi-trash"></i>
                {{ revokingShareId === share.id ? "Revoking..." : "Revoke" }}
              </button>
            </div>
          </li>
        </ul>
        <p v-else class="share-hint"><small>No active share links.</small></p>
        <div v-if="createdShareUrl" class="share-created">
          <label class="share-created-label">
            New link
            <input
              ref="shareUrlInput"
              :value="createdShareUrl"
              type="text"
              readonly
              @focus="$event.target.select()"
            />
          </label>
          <div class="share-created-actions">
            <button class="secondary" @click="copyCreatedUrl()">
              <i class="bi bi-clipboard"></i> Copy URL
            </button>
            <button class="secondary outline" @click="createdShareUrl = ''">
              Dismiss
            </button>
          </div>
        </div>
        <div v-else class="share-create">
          <label class="share-expiry-label">
            Expires after
            <select v-model="expiresInDays" class="share-expiry-select">
              <option :value="7">7 days</option>
              <option :value="30">30 days</option>
              <option :value="0">Never</option>
            </select>
          </label>
          <button
            class="secondary outline"
            :disabled="creatingShare"
            @click="createShare()"
          >
            <i class="bi bi-link-45deg"></i>
            {{ creatingShare ? "Creating..." : "Create Link" }}
          </button>
        </div>
      </template>
    </template>
  </div>
</template>

<script>
import { ShareService } from "~~/services/ShareService";
import { handleError, EventBus, EventTypes } from "~~/services/EventBus";
import { copyText } from "~~/utils/Clipboard";
import { formatDate } from "~~/utils/Format";

export default {
  props: {
    accountId: {
      type: String,
      default: "",
    },
    scope: {
      type: String,
      default: "",
      validator: (value) => ["", "folder", "album", "file"].includes(value),
    },
    scopeId: {
      type: String,
      default: "",
    },
    targetName: {
      type: String,
      default: "",
    },
    mode: {
      type: String,
      default: "scoped",
      validator: (value) => ["scoped", "global"].includes(value),
    },
    isAdmin: {
      type: Boolean,
      default: false,
    },
    accounts: {
      type: Array,
      default: () => [],
    },
  },
  emits: ["onChanged"],
  data() {
    return {
      shares: [],
      loading: false,
      creatingShare: false,
      revokingShareId: "",
      rotatingShareId: "",
      expiresInDays: 30,
      createdShareUrl: "",
      createdShareId: "",
      loadSeq: 0,
    };
  },
  computed: {
    scopeLabel() {
      if (this.scope === "album") {
        return this.targetName ? `album "${this.targetName}"` : "album";
      }
      if (this.scope === "file") {
        return this.targetName ? `file "${this.targetName}"` : "file";
      }
      return this.targetName ? `folder "${this.targetName}"` : "folder";
    },
    filterKey() {
      if (this.mode === "global") {
        return `global|${this.accountId}|${this.scope}`;
      }
      return `scoped|${this.accountId}|${this.scope}|${this.scopeId}`;
    },
  },
  watch: {
    filterKey() {
      this.loadShares();
    },
    isAdmin(admin) {
      if (admin) {
        this.loadShares();
      }
    },
  },
  async created() {
    await this.loadShares();
  },
  methods: {
    formatDate,
    accountName(accountId) {
      const account = (this.accounts || []).find(
        (entry) => entry.id === accountId,
      );
      return account ? account.name : "";
    },
    scopeIcon(scope) {
      if (scope === "album") return "bi bi-collection";
      if (scope === "file") return "bi bi-file-earmark-image";
      return "bi bi-folder2";
    },
    async loadShares() {
      if (!this.isAdmin) return;
      const seq = ++this.loadSeq;
      this.loading = true;
      try {
        let filters;
        if (this.mode === "global") {
          filters = {
            accountId: this.accountId || undefined,
            scope: this.scope || undefined,
          };
        } else {
          if (!this.accountId || !this.scope || !this.scopeId) {
            return;
          }
          filters = {
            accountId: this.accountId,
            scope: this.scope,
            scopeId: this.scopeId,
          };
        }
        const shares = await ShareService.listAll(filters);
        if (seq !== this.loadSeq) return;
        this.shares = shares;
      } catch (err) {
        if (seq === this.loadSeq) {
          handleError(err);
        }
      } finally {
        if (seq === this.loadSeq) {
          this.loading = false;
        }
      }
    },
    shareUrl(sharePath) {
      return ShareService.buildShareUrl(
        ShareService.parseShareToken(sharePath),
      );
    },
    async copyShare(share) {
      if (!share || !share.sharePath) return;
      try {
        await copyText(this.shareUrl(share.sharePath));
        EventBus.emit(EventTypes.ALERT_MESSAGE, { text: "Share link copied" });
      } catch (err) {
        handleError(err);
      }
    },
    async copyCreatedUrl() {
      if (!this.createdShareUrl) return;
      try {
        await copyText(this.createdShareUrl);
        EventBus.emit(EventTypes.ALERT_MESSAGE, { text: "Share link copied" });
      } catch (err) {
        handleError(err);
      }
    },
    async createShare() {
      if (this.creatingShare) return;
      this.creatingShare = true;
      try {
        const created = await ShareService.createForScope({
          accountId: this.accountId,
          scope: this.scope,
          scopeId: this.scopeId,
          expiresInDays:
            this.expiresInDays > 0 ? this.expiresInDays : undefined,
        });
        this.createdShareId = created.shareId;
        this.createdShareUrl = this.shareUrl(created.sharePath);
        await this.loadShares();
        this.$emit("onChanged");
      } catch (err) {
        handleError(err);
      } finally {
        this.creatingShare = false;
      }
    },
    async rotateShare(share) {
      if (this.rotatingShareId) return;
      this.rotatingShareId = share.id;
      try {
        const rotated = await ShareService.rotate(share.id);
        const rotatedUrl = this.shareUrl(rotated.sharePath);
        if (this.mode === "global") {
          await this.loadShares();
          try {
            await copyText(rotatedUrl);
          } catch {
            // Clipboard access is best effort; the new link is listed now.
          }
          EventBus.emit(EventTypes.ALERT_MESSAGE, {
            text: "Link rotated and copied",
          });
        } else {
          this.createdShareId = rotated.shareId || share.id;
          this.createdShareUrl = rotatedUrl;
          await this.loadShares();
        }
        this.$emit("onChanged");
      } catch (err) {
        handleError(err);
      } finally {
        this.rotatingShareId = "";
      }
    },
    async revokeShare(share) {
      if (this.revokingShareId) return;
      this.revokingShareId = share.id;
      try {
        await ShareService.revokeById(share.id);
        if (
          this.mode === "scoped" &&
          this.createdShareUrl &&
          share.id === this.createdShareId
        ) {
          this.createdShareUrl = "";
          this.createdShareId = "";
        }
        this.shares = this.shares.filter((entry) => entry.id !== share.id);
        if (this.mode === "global") {
          EventBus.emit(EventTypes.ALERT_MESSAGE, {
            text: "Share link revoked",
          });
        }
        this.$emit("onChanged");
      } catch (err) {
        handleError(err);
      } finally {
        this.revokingShareId = "";
      }
    },
  },
};
</script>

<style scoped>
.share-links-panel {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
}
.share-hint {
  margin: 0 0 var(--space-sm) 0;
}
.share-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-md);
  padding: var(--space-3xl) var(--space-base);
  opacity: 0.7;
  text-align: center;
}
.share-state i {
  font-size: var(--icon-size-lg);
}
.share-state p {
  margin: 0;
}
.share-list {
  list-style: none;
  padding: 0;
  margin: 0 0 var(--space-sm) 0;
  max-height: 40vh;
  overflow-y: auto;
}
.share-item {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--space-sm);
  padding: var(--space-xs) 0;
  border-bottom: 1px solid var(--color-border-light);
}
.share-item:last-child {
  border-bottom: none;
}
.share-item-info {
  display: grid;
  gap: var(--space-xs);
  opacity: 0.85;
}
.share-legacy {
  margin: 0;
  color: var(--color-warning);
}
.share-item-actions {
  display: flex;
  gap: var(--space-xs);
  flex-shrink: 0;
}
.share-item-btn {
  width: auto;
  margin: 0;
}
.share-created-label {
  display: flex;
  flex-direction: column;
  gap: var(--space-xs);
}
.share-created input {
  width: 100%;
  font-size: var(--font-xs);
}
.share-created-actions {
  display: flex;
  gap: var(--space-sm);
  margin-top: var(--space-xs);
}
.share-created-actions button {
  width: auto;
  margin: 0;
}
.share-create {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-sm);
}
.share-create button {
  width: auto;
  margin: 0;
}
.share-expiry-label {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
  white-space: nowrap;
}
.share-expiry-select {
  width: auto;
  margin: 0;
}
.shares-list {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-base);
}
.share-row {
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  padding: var(--space-sm) var(--space-base);
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
}
.share-row-main {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-sm);
}
.share-scope {
  display: inline-flex;
  align-items: center;
  gap: var(--space-xs);
  font-size: var(--font-xs);
  text-transform: capitalize;
  padding: var(--badge-padding);
  border-radius: var(--radius-full);
  background: var(--color-bg-hover);
}
.share-target {
  word-break: break-word;
}
.share-account {
  opacity: 0.6;
}
.share-details {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(10em, 1fr));
  gap: var(--space-sm);
  margin: 0;
}
.share-details div {
  min-width: 0;
}
.share-details dt {
  font-size: var(--font-xs);
  opacity: 0.6;
}
.share-details dd {
  margin: 0;
  font-size: var(--font-sm);
  word-break: break-word;
}
.share-row-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-sm);
}
.share-action {
  width: auto;
  margin: 0;
}
@media (max-width: 37.5em) {
  .share-item {
    grid-template-columns: 1fr;
    align-items: start;
  }
  .share-create {
    flex-direction: column;
    align-items: flex-start;
  }
}
</style>
