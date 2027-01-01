<template>
  <div class="alert-stack">
    <transition-group name="alert-fade">
      <div
        v-for="slot in activeSlots"
        :key="slot.type"
        :class="'alert-message alert-' + slot.type"
      >
        {{ slot.text }}
      </div>
    </transition-group>
  </div>
</template>

<script>
import { EventBus, EventTypes } from "../services/EventBus";

export default {
  name: "AlertMessages",
  data() {
    return {
      // One slot per type: { text, type, timerId }
      slots: {},
    };
  },
  computed: {
    activeSlots() {
      return Object.values(this.slots);
    },
  },
  created() {
    this._alertHandler = (message) => {
      const type = message.type || "default";
      // Clear existing timer for this type
      if (this.slots[type]?.timerId) {
        clearTimeout(this.slots[type].timerId);
      }
      // Replace slot content
      const timerId = setTimeout(() => {
        const updated = { ...this.slots };
        delete updated[type];
        this.slots = updated;
      }, 5000);
      this.slots = {
        ...this.slots,
        [type]: { type, text: message.text, timerId },
      };
    };
    EventBus.on(EventTypes.ALERT_MESSAGE, this._alertHandler);
  },
  beforeUnmount() {
    if (this._alertHandler) {
      EventBus.off(EventTypes.ALERT_MESSAGE, this._alertHandler);
    }
    for (const slot of Object.values(this.slots)) {
      if (slot?.timerId) {
        clearTimeout(slot.timerId);
      }
    }
    this.slots = {};
  },
};
</script>

<style scoped>
.alert-stack {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
}

.alert-message {
  padding: var(--space-sm) var(--space-md);
  border-radius: var(--radius-md);
  font-size: var(--font-base);
  color: var(--color-text-inverse);
  background-color: var(--color-toast-bg);
  backdrop-filter: blur(4px);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
  box-shadow: 0 1px 4px var(--color-shadow-overlay);
}

.alert-info {
  background-color: var(--color-toast-success-bg);
}

.alert-error {
  background-color: var(--color-toast-error-bg);
}

/* Transition */
.alert-fade-enter-active,
.alert-fade-leave-active {
  transition:
    opacity 0.3s ease,
    transform 0.3s ease;
}
.alert-fade-enter-from,
.alert-fade-leave-to {
  opacity: 0;
  transform: translateX(1rem);
}
</style>
