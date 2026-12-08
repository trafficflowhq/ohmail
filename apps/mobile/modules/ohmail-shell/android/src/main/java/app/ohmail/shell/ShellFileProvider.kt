package app.ohmail.shell

import android.content.Context
import android.net.Uri
import androidx.core.content.FileProvider
import java.io.File

/**
 * THE SHELL'S OWN FILE PROVIDER: the one folder of the cache a viewer may read, `shown` (`res/xml/ohmail_shell_files.xml`),
 * under the authority `<app>.shellfiles`. A class of its own, so the manifest merge never meets another library's
 * provider of the same class. Not exported; a viewer reads a file only through the one-use grant the view intent carries.
 */
class ShellFileProvider : FileProvider() {
  companion object {
    fun uriOf(context: Context, file: File): Uri =
      getUriForFile(context, "${context.packageName}.shellfiles", file)
  }
}
