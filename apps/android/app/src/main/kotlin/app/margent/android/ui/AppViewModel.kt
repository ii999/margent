package app.margent.android.ui

import android.app.Application
import android.os.Build
import android.util.Log
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import app.margent.android.R
import app.margent.android.protocol.HostClient
import app.margent.android.protocol.MobileVersions
import app.margent.android.protocol.PairingCode
import app.margent.android.protocol.PinnedConnection
import app.margent.android.protocol.UpdateTarget
import app.margent.android.reader.ReaderSession
import app.margent.android.storage.FilePairedDesktopStore
import app.margent.android.storage.PairedDesktop
import app.margent.android.storage.PairedDesktopStore
import app.margent.android.storage.ReaderPlaceStore
import app.margent.android.storage.ReadingCache
import kotlinx.coroutines.Dispatchers
import app.margent.android.storage.SharedPrefsReaderPlaceStore
import app.margent.android.storage.StorageException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

class AppViewModel(application: Application) : AndroidViewModel(application) {
  sealed interface Notice {
    data class Revoked(val name: String) : Notice
    data class PositionUnconfirmed(val name: String) : Notice
    data object StorageFailed : Notice
  }

  sealed interface PairingProblem {
    data object InvalidCode : PairingProblem
    data class Update(val target: UpdateTarget) : PairingProblem
    data object Refused : PairingProblem
    data object IdentityChanged : PairingProblem
    data class Unreachable(val localNetworkDenied: Boolean) : PairingProblem
    data object StorageFailed : PairingProblem
  }

  data class IdentityChoice(
    val code: PairingCode,
    val previous: PairedDesktop,
  )

  data class UiState(
    val desktops: List<PairedDesktop> = emptyList(),
    val session: ReaderSession? = null,
    val notice: Notice? = null,
    val showingComputers: Boolean = false,
    val scanning: Boolean = false,
    val pairing: Boolean = false,
    val pairingProblem: PairingProblem? = null,
    val identityChoice: IdentityChoice? = null,
  )

  private val placeStore: ReaderPlaceStore = SharedPrefsReaderPlaceStore(application)
  private val desktopStore: PairedDesktopStore = FilePairedDesktopStore.create(application, placeStore)

  private val _uiState = MutableStateFlow(UiState())
  val uiState: StateFlow<UiState> = _uiState.asStateFlow()

  private var inForeground = true
  private var leaving = false
  var onOpenExternal: ((String) -> Unit)? = null

  init {
    reloadDesktops()
  }

  private fun reloadDesktops() {
    try {
      val list = desktopStore.all().map { saved ->
        if (saved.customName == null && saved.usesGeneratedName) {
          saved.copy(name = getApplication<Application>().getString(R.string.desktop_default_name, saved.displayHost))
        } else {
          saved
        }
      }
      _uiState.update { it.copy(desktops = list) }
    } catch (_: StorageException) {
      _uiState.update { it.copy(desktops = emptyList(), notice = Notice.StorageFailed) }
    }
  }

  fun restore() {
    val state = _uiState.value
    if (state.session != null || leaving) return
    val lastPin = placeStore.lastDesktop
    val target = state.desktops.firstOrNull { it.pin == lastPin } ?: state.desktops.firstOrNull()
    if (target != null) {
      open(target)
    }
  }

  fun onForegroundChanged(foreground: Boolean) {
    inForeground = foreground
    if (foreground) {
      val current = _uiState.value.session
      if (current != null) current.retry() else restore()
    }
  }

  fun showComputers(show: Boolean) {
    _uiState.update { it.copy(showingComputers = show) }
  }

  fun showScanner(show: Boolean) {
    _uiState.update {
      if (show) it.copy(scanning = true, showingComputers = false)
      else it.copy(scanning = false)
    }
  }

  fun dismissNotice() {
    _uiState.update { it.copy(notice = null) }
  }

  fun dismissPairingProblem() {
    _uiState.update { it.copy(pairingProblem = null) }
  }

  fun dismissIdentityChoice() {
    _uiState.update { it.copy(identityChoice = null) }
  }

  fun switchTo(desktop: PairedDesktop) {
    _uiState.update { it.copy(showingComputers = false) }
    val current = _uiState.value.session
    if (leaving || current?.desktop?.pin == desktop.pin) return
    viewModelScope.launch {
      if (current != null) {
        val confirmed = try {
          leaving = true
          if (current.state.value.phase == ReaderSession.Phase.Live) {
            current.leave()
          } else {
            true
          }
        } finally {
          leaving = false
        }
        if (!confirmed) {
          _uiState.update { it.copy(notice = Notice.PositionUnconfirmed(current.desktop.name)) }
        }
        if (_uiState.value.session !== current) return@launch
      }
      if (_uiState.value.desktops.none { it.pin == desktop.pin }) {
        current?.restoreVisibleIfLive()
        return@launch
      }
      open(desktop)
    }
  }

  fun rename(desktop: PairedDesktop, rawName: String) {
    val trimmed = rawName.trim()
    if (trimmed.isEmpty()) return
    val current = _uiState.value.desktops.firstOrNull { it.pin == desktop.pin } ?: return
    val renamed = current.copy(name = trimmed.take(100), customName = true)
    try {
      desktopStore.save(renamed)
    } catch (_: StorageException) {
      _uiState.update { it.copy(notice = Notice.StorageFailed) }
    }
    reloadDesktops()
  }

  fun forget(desktop: PairedDesktop) {
    val current = _uiState.value.session?.desktop?.pin == desktop.pin
    if (current) {
      _uiState.value.session?.retire()
      _uiState.update { it.copy(session = null) }
    }
    try {
      removeEnrollment(desktop.pin)
    } catch (_: StorageException) {
      _uiState.update { it.copy(notice = Notice.StorageFailed) }
    }
    reloadDesktops()
    if (current) restore()
    if (_uiState.value.desktops.isEmpty()) {
      _uiState.update { it.copy(showingComputers = false) }
    }
  }

  fun scanned(payload: String) {
    _uiState.update { it.copy(scanning = false) }
    when (val scan = PairingCode.decode(payload)) {
      PairingCode.Scan.Invalid ->
        _uiState.update { it.copy(pairingProblem = PairingProblem.InvalidCode) }
      is PairingCode.Scan.Update ->
        _uiState.update { it.copy(pairingProblem = PairingProblem.Update(scan.target)) }
      is PairingCode.Scan.Pair -> {
        val previous = _uiState.value.desktops.firstOrNull {
          it.recognizes(scan.code.endpoint.origin) && it.pin != scan.code.pin
        }
        if (previous != null) {
          _uiState.update { it.copy(identityChoice = IdentityChoice(scan.code, previous)) }
        } else {
          viewModelScope.launch { pair(scan.code) }
        }
      }
    }
  }

  fun pairWithNewIdentity(choice: IdentityChoice) {
    _uiState.update { it.copy(identityChoice = null) }
    viewModelScope.launch { pair(choice.code) }
  }

  private suspend fun pair(code: PairingCode) {
    if (_uiState.value.pairing) return
    _uiState.update { it.copy(pairing = true, pairingProblem = null) }
    val connection = PinnedConnection(endpoint = code.endpoint, pin = code.pin)
    try {
      val client = HostClient(connection)
      val saved = _uiState.value.desktops.firstOrNull { it.pin == code.pin }
      var proof: String? = null
      if (saved != null) {
        when (val check = client.checkSession(saved.credential)) {
          HostClient.Check.Ready -> proof = saved.credential
          HostClient.Check.Revoked -> {
            if (_uiState.value.session?.desktop?.pin == saved.pin) {
              _uiState.value.session?.retire()
              _uiState.update { it.copy(session = null) }
            }
            runCatching { removeEnrollment(saved.pin) }
            reloadDesktops()
          }
          is HostClient.Check.Incompatible -> {
            _uiState.update { it.copy(pairingProblem = PairingProblem.Update(check.target)) }
            return
          }
          HostClient.Check.IdentityChanged -> {
            _uiState.update { it.copy(pairingProblem = PairingProblem.IdentityChanged) }
            return
          }
          is HostClient.Check.Unreachable -> {
            _uiState.update { it.copy(pairingProblem = PairingProblem.Unreachable(false)) }
            return
          }
        }
      }

      val deviceName = MobileVersions.sanitizeDeviceName(Build.MODEL)
      when (val result = client.pair(secret = code.secret, name = deviceName, proof = proof)) {
        is HostClient.Pairing.Paired -> {
          val defaultName = getApplication<Application>().getString(
            R.string.desktop_default_name,
            code.endpoint.displayHost,
          )
          val desktop = PairedDesktop(
            pin = code.pin,
            endpoint = code.endpoint.origin,
            name = saved?.name ?: defaultName,
            deviceId = result.deviceId,
            credential = result.credential,
            customName = saved?.usesGeneratedName == false,
          )
          try {
            desktopStore.save(desktop)
          } catch (_: StorageException) {
            _uiState.update { it.copy(pairingProblem = PairingProblem.StorageFailed) }
            return
          }
          reloadDesktops()
          _uiState.update { it.copy(showingComputers = false) }
          if (_uiState.value.session?.desktop?.pin == desktop.pin) {
            _uiState.value.session?.retire()
            _uiState.update { it.copy(session = null) }
            open(desktop)
          } else {
            switchTo(desktop)
          }
        }
        HostClient.Pairing.Refused ->
          _uiState.update { it.copy(pairingProblem = PairingProblem.Refused) }
        is HostClient.Pairing.Incompatible ->
          _uiState.update { it.copy(pairingProblem = PairingProblem.Update(result.target)) }
        HostClient.Pairing.IdentityChanged ->
          _uiState.update { it.copy(pairingProblem = PairingProblem.IdentityChanged) }
        is HostClient.Pairing.Unreachable ->
          _uiState.update { it.copy(pairingProblem = PairingProblem.Unreachable(false)) }
      }
    } finally {
      connection.invalidate()
      _uiState.update { it.copy(pairing = false) }
    }
  }

  private fun saveVerified(updated: PairedDesktop): PairedDesktop {
    val current = _uiState.value.desktops.firstOrNull { it.pin == updated.pin } ?: return updated
    if (current.credential != updated.credential) return updated
    val custom = !current.usesGeneratedName
    val name = if (custom) current.name else updated.routes?.name?.takeIf { it.isNotBlank() }?.take(100)
      ?: current.name
    val merged = updated.copy(name = name, customName = custom)
    if (merged == current) return current
    try {
      desktopStore.save(merged)
      reloadDesktops()
    } catch (_: StorageException) {
      _uiState.update { it.copy(notice = Notice.StorageFailed) }
    }
    return merged
  }

  private fun open(desktop: PairedDesktop) {
    _uiState.value.session?.retire()
    val next = ReaderSession(
      appContext = getApplication(),
      desktop = desktop,
      placeStore = placeStore,
      isInForeground = { inForeground },
      onRevoked = { revoked -> handleRevoked(revoked) },
      onVerified = ::saveVerified,
      onShowComputers = { showComputers(true) },
      onOpenExternal = { url -> onOpenExternal?.invoke(url) },
    )
    _uiState.update { it.copy(session = next) }
    placeStore.lastDesktop = desktop.pin
    next.start()
  }

  private fun removeEnrollment(pin: String) {
    viewModelScope.launch(Dispatchers.IO) {
      runCatching { ReadingCache.forget(getApplication(), pin) }.onFailure {
        Log.w("AppViewModel", "Could not remove the forgotten computer's saved books.", it)
      }
    }
    desktopStore.remove(pin)
  }

  private fun handleRevoked(revoked: ReaderSession) {
    if (_uiState.value.session !== revoked) return
    val desktop = revoked.desktop
    val removed = try {
      removeEnrollment(desktop.pin)
      true
    } catch (_: StorageException) {
      false
    }
    reloadDesktops()
    _uiState.update {
      it.copy(
        notice = if (removed) Notice.Revoked(desktop.name) else Notice.StorageFailed,
        session = null,
      )
    }
    // A record that could not be removed would reopen the revoked desktop and repeat the revocation.
    if (removed) restore()
  }

  override fun onCleared() {
    _uiState.value.session?.retire()
    super.onCleared()
  }
}
