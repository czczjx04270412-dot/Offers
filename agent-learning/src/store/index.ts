import { configureStore } from '@reduxjs/toolkit'
import path, { bindPathSync, pathSyncListener, setSyncState } from './modules/pathStore'
import chatDrafts from './modules/chatDrafts'
import { LEARNING_USER_ID } from '../utils/store'

// A module-local provider keeps the original learning state independent of resume state.
const localUser = { userId: LEARNING_USER_ID, userInfo: { data: { id: '1' } } }
const store = configureStore({
  reducer: {
    user: () => localUser,
    path,
    chatDrafts,
  },
  middleware: defaults => defaults().prepend(pathSyncListener.middleware),
})
bindPathSync((userId, state) => store.dispatch(setSyncState({ userId, sync: state })))
export type RootState = ReturnType<typeof store.getState>
export type AppDispatch = typeof store.dispatch
export default store
