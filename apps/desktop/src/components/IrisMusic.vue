<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { usePlayer } from '@/lib/player'
import { locale } from '@/lib/i18n'
import { tones, irisCopy } from '@/lib/iris-copy'
import './iris-record.css'

const key = 'lyco.music.iris'
const selected = ref(0)
try {
  selected.value = Math.max(
    0,
    tones.findIndex((t) => t === localStorage.getItem(key)),
  )
} catch {
  /* Storage is optional in private windows. */
}
function choose(i: number) {
  if (!tones[i]) return
  selected.value = i
  try {
    localStorage.setItem(key, tones[i])
  } catch {
    /* Keep the session selection. */
  }
}
const copy = computed(() => irisCopy[locale.value] ?? irisCopy['en-US'])
const router = useRouter()
const player = usePlayer()
const item = computed(() => player.state.playingItem ?? player.current.value)
</script>

<template>
  <section
    class="sky"
    :data-iris-record="tones[selected]"
    :aria-label="copy.themes"
  >
    <div class="disc" aria-hidden="true">
      <span
        :key="item?.id"
        class="ly-record"
        :data-playing="player.state.playing"
        ><i
      /></span>
    </div>
    <div class="info">
      <small>✦　LYCO MUSIC　 /　0{{ selected + 1 }}</small>
      <h2 :key="selected" :title="item?.name">
        {{ item?.name || copy.names[selected] }}
      </h2>
      <template v-if="item">
        <p>{{ item.singer }}</p>
        <button class="pill" @click="player.toggle()">
          {{ player.state.playing ? copy.pause : copy.play }}
        </button>
        <button class="pill next" @click="player.next()">
          {{ copy.next }}
        </button>
      </template>
      <button
        v-else
        class="pill"
        @click="
          router.push({ name: 'search', query: { q: copy.queries[selected] } })
        "
      >
        {{ copy.search }} · {{ copy.queries[selected] }} ↗
      </button>
    </div>
    <div role="group" :aria-label="copy.themes" class="tones">
      <button
        v-for="(tone, i) in tones"
        :key="tone"
        :data-iris-record="tone"
        :aria-pressed="selected === i"
        :title="copy.names[i]"
        :aria-label="copy.names[i]"
        @click="choose(i)"
      >
        <i aria-hidden="true" />
      </button>
    </div>
  </section>
</template>

<style scoped>
.sky {
  position: relative;
  isolation: isolate;
  overflow: hidden;
  border-radius: 20px;
  margin-bottom: 24px;
  background:
    radial-gradient(ellipse at 85% 135%, var(--ir-light), transparent 44%),
    linear-gradient(118deg, var(--ir-night) 32%, var(--ir-mid));
  padding: 26px 5% 10px;
  color: white;
  container-type: inline-size;
}
.sky::before {
  content: '';
  position: absolute;
  inset: 0;
  z-index: -1;
  background:
    radial-gradient(1.5px 1.5px at 43% 30%, #fff, transparent) 0 0/83px 81px,
    radial-gradient(2px 2px at 66% 65%, #fff, transparent) 0 0/149px 93px;
  mask-image: linear-gradient(90deg, transparent 18%, black);
}
.disc {
  position: absolute;
  width: clamp(82px, 27%, 180px);
  right: 12%;
  top: 47%;
  transform: translateY(-50%);
  z-index: -1;
}
.disc::after {
  content: '✦';
  color: var(--ir-light);
  font-size: 29px;
  position: absolute;
  right: -15%;
  top: 1%;
}
.info {
  width: 55%;
  min-height: 150px;
}
small {
  letter-spacing: 0.14em;
  font-size: 10px;
  font-weight: 700;
  color: var(--ir-light);
}
h2,
p {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  margin: 6px 0;
  line-height: 1.25;
}
h2 {
  font-weight: 750;
  font-size: clamp(26px, 6cqw, 42px);
}
button {
  cursor: pointer;
  border-radius: 30px;
  min-height: 44px;
}
button:focus-visible {
  outline: 2px solid white;
  outline-offset: 2px;
}
.pill {
  background: #fff9eb;
  color: #19192f;
  padding: 6px 16px;
  font-size: 14px;
  font-weight: 600;
  margin-top: 6px;
}
.next {
  margin-left: 6px;
  background: #17183290;
  color: white;
}
.tones {
  display: flex;
  width: fit-content;
  max-width: 100%;
  flex-wrap: wrap;
  margin-left: -8px;
}
.tones button {
  width: 44px;
  display: grid;
  place-items: center;
}
.tones i {
  display: block;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: linear-gradient(
    150deg,
    var(--ir-night),
    var(--ir-mid) 46%,
    var(--ir-light)
  );
  border: 1px solid #fff8;
}
[aria-pressed='true'] i {
  outline: 2px solid white;
  outline-offset: 3px;
}
@container (max-width:480px) {
  .disc {
    right: 7%;
    top: 36%;
  }
  .info {
    width: 63%;
  }
  .pill {
    padding: 6px 10px;
    font-size: 13px;
  }
  .tones {
    margin: auto;
    width: 100%;
    justify-content: space-between;
  }
  .tones button {
    width: 16.66%;
  }
}
@media (prefers-reduced-motion: no-preference) {
  h2,
  .ly-record {
    animation: rise 0.4s ease-out;
  }
  .tones button:hover i {
    transform: scale(1.1);
  }
  @keyframes rise {
    from {
      opacity: 0.3;
      transform: translateY(8px);
    }
  }
}
</style>
